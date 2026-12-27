//! The tests of the kits' copies (kition-board, kition-doc, kition-slide, kition-sheet, kition-cad,
//! kition-film, kition-layout, kition-table), run for each kit's format.

use std::cell::{Cell, RefCell};

use super::*;

thread_local! {
    /// The entries besides the container's own that a write on this thread compressed, by name.
    pub(super) static COMPRESSED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    /// The largest entry on this thread.
    static MAX_ENTRY: Cell<u64> = const { Cell::new(MAX_ENTRY_BYTES) };
}

pub(super) fn max_entry_bytes() -> u64 {
    MAX_ENTRY.get()
}

/// What `run` gives while no entry may be larger than `limit`.
fn with_max_entry<T>(limit: u64, run: impl FnOnce() -> T) -> T {
    MAX_ENTRY.set(limit);
    let given = run();
    MAX_ENTRY.set(MAX_ENTRY_BYTES);
    given
}

/// What `write` makes, with the names of the entries it compressed.
fn compressed_by<T>(write: impl FnOnce() -> T) -> (T, Vec<String>) {
    COMPRESSED.take();
    let written = write();
    (written, COMPRESSED.take())
}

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

/// An entry whose name ends in a slash is an entry like any other: its content is not lost because
/// the name reads as a folder's, and a folder without content is written back too (M25).
#[test]
fn an_entry_named_like_a_folder_is_written_back() {
    for f in FORMATS {
        let bytes = zip_of(&[
            ("mimetype", f.media_type.as_bytes(), false),
            ("meta.json", &meta_json(&f), true),
            ("content.json", b"content", true),
            ("later/", b"", false),
            ("later/notes/", b"what another program wrote", true),
        ]);
        let back = f.read(&bytes).unwrap();
        assert_eq!(back.extra, [("later/".to_owned(), Vec::new()), ("later/notes/".to_owned(), b"what another program wrote".to_vec())]);
        let saved = f.write(&back).unwrap();
        assert_eq!(f.read(&saved).unwrap(), back);
        assert_eq!(f.write(&back).unwrap(), saved);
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

/// Bytes that are no even pattern, as a recording's are.
fn recording(seed: u32, len: usize) -> Vec<u8> {
    let mut state = seed;
    (0..len)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            state.to_be_bytes()[0] >> 4
        })
        .collect()
}

/// An asset's entry name; the container does not check the hash, the kit does.
fn asset(n: u8) -> String {
    format!("{ASSETS}{}", format!("{n:02x}").repeat(32))
}

/// A file of `f` with these assets, each packed with its own options, as another program or another
/// build may write one.
fn packed_elsewhere(f: &Format, assets: &[(String, Vec<u8>, zip::write::SimpleFileOptions)]) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        let entry = zip::write::SimpleFileOptions::default().last_modified_time(zip::DateTime::default()).system(zip::System::Unix);
        zip.start_file(MIMETYPE, entry.compression_method(zip::CompressionMethod::Stored)).unwrap();
        zip.write_all(f.media_type.as_bytes()).unwrap();
        zip.start_file(META, entry).unwrap();
        zip.write_all(&meta_json(f)).unwrap();
        zip.start_file(CONTENT, entry).unwrap();
        zip.write_all(b"content").unwrap();
        for (name, bytes, options) in assets {
            zip.start_file(name.as_str(), options.last_modified_time(zip::DateTime::default()).system(zip::System::Unix)).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    out.into_inner()
}

/// While a document is open, a save compresses the assets the last save did not write and no other,
/// however many and however large they are.
#[test]
fn an_asset_the_last_save_wrote_is_not_compressed_again() {
    for f in FORMATS {
        let mut document = Container { extra: (1..=3).map(|n| (asset(n), recording(n.into(), 100_000))).collect(), ..sample() };
        let (first, all) = compressed_by(|| f.write_over(&document, None).unwrap());
        assert_eq!(all, [asset(1), asset(2), asset(3)], "the first save");
        assert_eq!(first.bytes(), f.write(&document).unwrap(), "the same bytes as a file written new");

        document.content = b"another title".to_vec();
        let (second, none) = compressed_by(|| f.write_over(&document, Some(&first)).unwrap());
        assert_eq!(none, Vec::<String>::new(), "only the title changed");
        assert_eq!(second.bytes(), f.write(&document).unwrap(), "the same bytes as a file written new");
        assert_eq!(f.read(second.bytes()).unwrap().extra, document.extra);

        document.extra.remove(0);
        document.extra.push((asset(4), recording(4, 100_000)));
        document.extra.push(("later/notes.txt".into(), b"notes".to_vec()));
        let (third, added) = compressed_by(|| f.write_over(&document, Some(&second)).unwrap());
        assert_eq!(added, [asset(4), "later/notes.txt".to_owned()], "one recording is gone and one is new");
        assert_eq!(third.into_bytes(), f.write(&document).unwrap());
    }
}

/// Between two saves only the assets that had to be compressed are kept, once however many saves there
/// are, and no more of them than the caller says.
#[test]
fn what_is_kept_of_a_saved_file_is_the_assets_it_compressed() {
    let song = [&b"ID3\x04\0"[..], &recording(9, 400_000)].concat();
    for f in FORMATS {
        let recordings = [(asset(1), recording(1, 100_000)), (asset(2), recording(2, 100_000))];
        let mut document = Container { extra: [vec![(asset(3), song.clone())], recordings.to_vec()].concat(), ..sample() };
        let whole = f.write(&document).unwrap();
        let mut first = f.write_over(&document, None).unwrap();
        assert_eq!(first.take_bytes(usize::MAX), whole);
        assert!(first.bytes().is_empty());
        // Half of a recording is its first four bits, always 0.
        assert!((80_000..150_000).contains(&first.kept()), "the two recordings, packed, and not the song: {}", first.kept());

        document.content = b"another title".to_vec();
        let (mut second, none) = compressed_by(|| f.write_over(&document, Some(&first)).unwrap());
        assert_eq!((none, second.compressed()), (Vec::new(), 0));
        assert_eq!(second.take_bytes(usize::MAX), f.write(&document).unwrap(), "the same bytes as a file written new");
        assert!(Arc::ptr_eq(second.kept.as_ref().unwrap(), first.kept.as_ref().unwrap()), "not a second time in memory");

        // One is gone: it is not kept on.
        document.extra.pop();
        let (mut third, none) = compressed_by(|| f.write_over(&document, Some(&second)).unwrap());
        assert_eq!(none, Vec::<String>::new());
        assert_eq!(third.take_bytes(usize::MAX), f.write(&document).unwrap());
        assert!(third.kept() < 75_000, "{}", third.kept());

        // Room for one of two, and for none.
        document.extra.extend(recordings[1..].iter().cloned());
        let whole = f.write(&document).unwrap();
        for (most, again) in [(80_000, vec![asset(2)]), (10_000, vec![asset(1), asset(2)])] {
            let mut last = f.write_over(&document, None).unwrap();
            assert_eq!(last.take_bytes(most), whole);
            assert!(last.kept() <= most, "{} of {most}", last.kept());
            let (next, compressed) = compressed_by(|| f.write_over(&document, Some(&last)).unwrap());
            assert_eq!(compressed, again);
            assert_eq!(next.bytes(), whole);
        }

        // Nothing in the file can be used again: nothing is kept.
        document.extra.truncate(1);
        let mut last = f.write_over(&document, None).unwrap();
        last.take_bytes(usize::MAX);
        assert_eq!(last.kept(), 0);
    }
}

/// An asset whose content is packed already is stored, by the first save too, whatever it is called;
/// one that is not is deflated, also when it only begins a little like one that is.
#[test]
fn an_asset_that_is_packed_already_is_stored() {
    let starting = |start: &[u8]| [start, &recording(9, 20_000)].concat();
    let packed = [
        &b"\x89PNG\r\n\x1a\n"[..],
        b"\xff\xd8\xff\xe0",
        b"GIF89a",
        b"RIFF\x10\x4e\0\0WEBPVP8 ",
        b"fLaC\0\0\0\x22",
        b"OggS\0\x02",
        b"ID3\x04\0",
        // A frame of an MP3 at 44,100 Hz without a tag, one at 22,050 Hz, and one of an AAC file.
        b"\xff\xfb\x90\x64",
        b"\xff\xf3\x80\xc0",
        b"\xff\xf1\x50\x80",
        b"\0\0\0\x20ftypM4A ",
        b"\x1aE\xdf\xa3",
        b"\x28\xb5\x2f\xfd\x04",
    ];
    let loose = [
        &b"RIFF\x10\x4e\0\0WAVEfmt "[..],
        b"FORM\0\0\0\0AIFF",
        b"KSMB",
        // Text in UTF-16, and what follows 0xFF in no frame there is.
        b"\xff\xfeA\0",
        b"\xff\xfb\xf0\0",
        b"\xff\xff\xff\xff",
        b"<svg xmlns",
        b"",
    ];
    let method = |bytes: &[u8]| {
        let written = FORMATS[0].write(&Container { extra: vec![(asset(1), bytes.to_vec())], ..sample() }).unwrap();
        zip::ZipArchive::new(Cursor::new(&written)).unwrap().by_name(&asset(1)).unwrap().compression()
    };
    for start in packed {
        assert_eq!(method(&starting(start)), zip::CompressionMethod::Stored, "{start:?}");
    }
    for start in loose {
        assert_eq!(method(&starting(start)), zip::CompressionMethod::Deflated, "{start:?}");
    }

    for f in FORMATS {
        let mut document = Container {
            extra: vec![(asset(1), starting(b"ID3\x04\0")), (asset(2), recording(1, 50_000)), ("later/a.mp3".into(), starting(b"ID3"))],
            ..sample()
        };
        let (first, compressed) = compressed_by(|| f.write_over(&document, None).unwrap());
        assert_eq!(compressed, [asset(2), "later/a.mp3".to_owned()], "an entry that is no asset stays as it always was");
        assert_eq!(first.compressed(), 2);
        assert_eq!(f.read(first.bytes()).unwrap().extra, document.extra);
        document.content = b"another title".to_vec();
        document.extra.pop();
        let second = f.write_over(&document, Some(&first)).unwrap();
        assert_eq!(second.compressed(), 0, "the save after it");
        assert_eq!(f.read(second.bytes()).unwrap().extra, document.extra);
        assert_eq!(second.into_bytes(), f.write(&document).unwrap(), "the same bytes as a file written new");
    }
}

/// The same document is the same bytes whatever file it was read from: an asset another program or
/// an older build packed in its own way is packed anew by the first save, and only by that one.
#[test]
fn a_document_is_the_same_bytes_whatever_file_it_came_from() {
    let f = FORMATS[3];
    let assets = [(asset(1), recording(7, 60_000)), (asset(2), recording(8, 60_000))];
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let deflated =
        |level: i64| zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).compression_level(Some(level));
    let [one, two] = assets.clone();
    let files = [(stored, stored), (deflated(1), deflated(9)), (deflated(6), stored)]
        .map(|(a, b)| packed_elsewhere(&f, &[(one.0.clone(), one.1.clone(), a), (two.0.clone(), two.1.clone(), b)]));
    let whole = f.write(&f.read(&files[0]).unwrap()).unwrap();
    for file in &files {
        let document = f.read(file).unwrap();
        assert_eq!(document.extra, assets);
        let (first, packed) = compressed_by(|| f.write_over(&document, None).unwrap());
        assert_eq!(packed, [asset(1), asset(2)], "how a file read was packed is not known");
        assert_eq!(first.bytes(), whole);
        let (second, packed) = compressed_by(|| f.write_over(&document, Some(&first)).unwrap());
        assert_eq!(packed, Vec::<String>::new(), "the save after it");
        assert_eq!(second.bytes(), whole);
    }
}

/// A file that is damaged on disk while the document is open is whole again after the next save: no
/// packed byte comes from a file that this build did not write itself.
#[test]
fn a_damaged_packed_byte_is_not_carried_into_the_next_file() {
    let f = FORMATS[0];
    let document = Container { extra: vec![(asset(1), recording(1, 50_000)), (asset(2), recording(2, 50_000))], ..sample() };
    let saved = f.write_over(&document, None).unwrap();
    let mut on_disk = saved.bytes().to_vec();
    let (start, len) = {
        let mut zip = zip::ZipArchive::new(Cursor::new(saved.bytes())).unwrap();
        let index = zip.index_for_name_raw(asset(1).as_bytes()).unwrap();
        let entry = zip.by_index_raw(index).unwrap();
        (usize::try_from(entry.data_start().unwrap()).unwrap(), usize::try_from(entry.compressed_size()).unwrap())
    };
    // One packed byte: the directory, the size and the CRC-32 of the entry say what they said.
    on_disk[start + len / 2] ^= 0x10;
    assert!(damaged(f.read(&on_disk)), "the damaged file does not open");
    let next = f.write_over(&document, Some(&saved)).unwrap();
    assert_eq!(f.read(next.bytes()).unwrap().extra, document.extra, "the next file does");
    assert_eq!(next.bytes(), f.write(&document).unwrap());
}

/// What the last save wrote under an asset's name counts only while it is that asset's content.
#[test]
fn another_content_under_an_assets_name_is_packed_anew() {
    let f = FORMATS[0];
    let document = Container { extra: vec![(asset(1), recording(1, 50_000))], ..sample() };
    // The same name and the same length, one byte wrong; and another length.
    let mut wrong = document.clone();
    wrong.extra[0].1[100] ^= 1;
    let mut short = document.clone();
    short.extra[0].1.truncate(49_999);
    let none = Container { extra: Vec::new(), ..sample() };
    for (last, why) in [(&wrong, "a damaged copy of the asset"), (&short, "a cut copy of the asset"), (&none, "no asset")] {
        let last = f.write_over(last, None).unwrap();
        let (written, compressed) = compressed_by(|| f.write_over(&document, Some(&last)).unwrap());
        assert_eq!(compressed, [asset(1)], "{why}");
        assert_eq!(written.bytes(), f.write(&document).unwrap(), "{why}");
    }
}

/// Two contents can have one length and one CRC-32; the file holds the one that was given.
#[test]
fn another_content_of_the_same_length_and_crc_is_packed_anew() {
    let f = FORMATS[0];
    let document = Container { extra: vec![(asset(1), recording(1, 50_000))], ..sample() };
    let mut other = document.clone();
    // The bits of the CRC-32 polynomial itself: a difference its remainder does not show.
    for (byte, difference) in other.extra[0].1[1_000..].iter_mut().zip([0x41, 0x06, 0x71, 0xdb, 0x01]) {
        *byte ^= difference;
    }
    assert_ne!(other, document);
    assert_eq!(crc32fast::hash(&other.extra[0].1), crc32fast::hash(&document.extra[0].1));
    let last = f.write_over(&other, None).unwrap();
    let (written, compressed) = compressed_by(|| f.write_over(&document, Some(&last)).unwrap());
    assert_eq!(compressed, [asset(1)]);
    assert_eq!(f.read(written.bytes()).unwrap().extra, document.extra);
    assert_eq!(written.bytes(), f.write(&document).unwrap());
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

/// What a reader refuses for how it was packed is refused by the save, not handed out as saved: here
/// a `meta.json` that packs too well.
#[test]
fn a_save_refuses_what_would_not_open_again() {
    for f in FORMATS {
        let mut document = sample();
        document.meta.doc_id = "a".repeat(200_000);
        assert_eq!(f.write(&document), Err(ContainerError::Damaged("meta.json is compressed too much".into())));
        document.meta.doc_id = recording(5, 20_000).iter().map(|n| char::from(b'a' + n)).collect();
        assert_eq!(f.read(&f.write(&document).unwrap()).unwrap().meta.doc_id, document.meta.doc_id, "a long one that does not");
    }
}

/// The limit of `meta.json` is 100:1 itself, not everything below 101:1 (M27), for a save as for a
/// reader.
#[test]
fn a_meta_json_just_over_the_ratio_is_refused() {
    assert_eq!(packed_fits(META, 10_000, 100), Ok(()));
    assert_eq!(packed_fits(META, 10_001, 100), Err(ContainerError::Damaged("meta.json is compressed too much".into())));
    assert_eq!(packed_fits(CONTENT, 10_001, 100), Ok(()), "the limit is that of meta.json alone");
    let f = FORMATS[0];
    let mut refused = 0;
    for length in (8_000..24_000).step_by(16) {
        let mut document = sample();
        document.meta.doc_id = "a".repeat(length);
        let Ok(bytes) = f.write(&document) else {
            refused += 1;
            continue;
        };
        let mut zip = zip::ZipArchive::new(Cursor::new(&bytes[..])).unwrap();
        let entry = zip.by_name(META).unwrap();
        assert!(entry.size() <= entry.compressed_size() * MAX_META_RATIO, "{} bytes packed into {}", entry.size(), entry.compressed_size());
    }
    assert!(refused > 0 && refused < 1_000, "both sides of the limit were tried: {refused} refused");
}

/// Content that does not compress is a little larger packed: at the limit it would not open again.
#[test]
fn the_limit_of_an_entry_holds_for_its_packed_size() {
    let name = asset(1);
    assert_eq!(packed_fits(&name, MAX_ENTRY_BYTES, MAX_ENTRY_BYTES), Ok(()));
    for (size, packed) in [(MAX_ENTRY_BYTES, MAX_ENTRY_BYTES + 1), (MAX_ENTRY_BYTES + 1, 10)] {
        assert_eq!(packed_fits(&name, size, packed), Err(ContainerError::Damaged(format!("{name} is too large"))));
    }
}

/// A save of an asset of the largest size that does not compress is refused, as a reader refuses the
/// file: nothing is handed out as saved that does not open again.
#[test]
fn a_save_refuses_an_asset_too_large_once_packed() {
    let limit = 64 * 1024u32;
    let mut state = 7u32;
    let noise: Vec<u8> = (0..limit)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            state.to_be_bytes()[0]
        })
        .collect();
    let limit = u64::from(limit);
    for f in FORMATS {
        let with = |bytes: Vec<u8>| Container { extra: vec![(asset(1), bytes)], ..sample() };
        let too_large = ContainerError::Damaged(format!("{} is too large", asset(1)));
        let elsewhere = f.write(&with(noise.clone())).unwrap();
        let packed = zip::ZipArchive::new(Cursor::new(&elsewhere[..])).unwrap().by_name(&asset(1)).unwrap().compressed_size();
        assert!(packed > limit, "it is larger packed: {packed}");
        with_max_entry(limit, || {
            assert_eq!(f.write(&with(noise.clone())), Err(too_large.clone()), "a save");
            let last = f.write_over(&with(b"small".to_vec()), None).unwrap();
            assert_eq!(f.write_over(&with(noise.clone()), Some(&last)).err(), Some(too_large.clone()), "a later save");
            assert_eq!(f.read(&elsewhere), Err(too_large.clone()), "a reader");
            assert_eq!(f.write(&with([&noise[..], b"x"].concat())), Err(too_large.clone()), "one byte more");
            let less = with(noise[..noise.len() - 1024].to_vec());
            assert_eq!(f.read(&f.write(&less).unwrap()).unwrap().extra, less.extra, "one that fits");
        });
    }
}

/// A damaged file can name any place for its entries. CI runs this on a 32-bit target too, where the
/// places after it are past the largest number.
#[test]
fn a_place_past_the_end_of_the_file_is_damage_and_no_crash() {
    for f in FORMATS {
        let whole = f.write(&sample()).unwrap();
        let end = whole.windows(4).rposition(|w| w == b"PK\x05\x06").unwrap();
        for offset in [u32::MAX - 1, u32::MAX - 3, u32::MAX - 45, u32::try_from(whole.len()).unwrap()] {
            let mut bytes = whole.clone();
            bytes[end + 16..end + 20].copy_from_slice(&offset.to_le_bytes());
            assert!(!uses_zip64(&bytes), "{offset}");
            assert!(damaged(f.read(&bytes)), "{offset}");
        }
    }
}
