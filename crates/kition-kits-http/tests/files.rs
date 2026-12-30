//! `PUT /api/v1/kits/files`, as in-page kit editors save through it: a save replaces only the
//! document its editor opened, and a write without one makes a new file and never replaces one,
//! of any kit. (Ported from Kition's `kition-kits-http` tests.)

mod support;

use axum::body::Body;
use http::{Request, StatusCode};
use kition_kits::{ExpectedVersion, FileWrite, KitAgent, KitDefinition, KitManager};
use support::{api, send, write};

static MOCK: KitDefinition = KitDefinition {
    id: "kit.mock",
    name: "Mock kit",
    extensions: &["mocktext"],
    views: &[],
    creates: &[("mocktext", "mock.text")],
    base_name: "Untitled Mock kit",
    exports: &["mockout"],
    executable: None,
    protocol: Some("kition-kit/1"),
    version: "0.0.0",
    manifest: "{}",
    guide: None,
    checks: None,
    outline: None,
    agent: KitAgent {
        prefix: "mock",
        drafts: true,
        object_model: true,
        batch: true,
        create_size: true,
        noun: "mock document",
        formats: ".mocktext",
        reports: "its text",
        covers: "text edits",
        queries: "`append`",
        command: "text.append",
        use_for: None,
        render: None,
        parts: None,
        on_ranges: false,
        values: &[],
        editor_only: &[],
        export: None,
    },
};

/// A second kit, so that one kit's editor can try to write another kit's file.
static OTHER: KitDefinition = KitDefinition {
    id: "kit.other",
    name: "Other kit",
    extensions: &["mockpic"],
    views: &[],
    creates: &[],
    base_name: "Untitled Other kit",
    exports: &[],
    executable: None,
    protocol: Some("kition-kit/1"),
    version: "0.0.0",
    manifest: "{}",
    guide: None,
    checks: None,
    outline: None,
    agent: KitAgent {
        prefix: "other",
        drafts: true,
        object_model: true,
        batch: true,
        create_size: true,
        noun: "other document",
        formats: ".mockpic",
        reports: "its picture",
        covers: "nothing",
        queries: "nothing",
        command: "picture.noop",
        use_for: None,
        render: None,
        parts: None,
        on_ranges: false,
        values: &[],
        editor_only: &[],
        export: None,
    },
};

/// An in-page save replaces only the document its editor opened, and a write without one makes a
/// new file and never replaces one, of any kit. (Ported from Kition's `kition-kits-http` tests.)
#[tokio::test]
async fn an_in_page_save_writes_only_the_document_it_names() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["art/note.mocktext", "art/other.mocktext", "art/cover.mockpic"] {
        write(&dir.path().join(name), b"original");
    }
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None), (&OTHER, None)]);
    let app = support::app(&kits);
    let read = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap_or_default();
    let put = |uri: &str, body: &'static str| {
        let (app, uri) = (app.clone(), api(uri));
        async move {
            send(&app, Request::builder().method("PUT").uri(&uri).header("content-type", "application/octet-stream").body(Body::from(body)).unwrap())
                .await
                .status
        }
    };
    // A save names the document its editor opened; any other target is refused, whatever its kit.
    for uri in [
        "/kits/files?path=art/other.mocktext&document=art/note.mocktext",
        "/kits/files?path=art/cover.mockpic&document=art/note.mocktext",
        "/kits/files?path=art/cover.mockpic&document=art/cover.mocktext",
        "/kits/files?path=art/note.mockout&document=art/note.mockout",
        "/kits/files?path=art/note.txt&document=art/note.txt",
    ] {
        assert_eq!(put(uri, "taken").await, StatusCode::BAD_REQUEST, "{uri}");
    }
    // Without a document, a write makes a new file and never replaces one, of any kit.
    for uri in ["/kits/files?path=art/other.mocktext", "/kits/files?path=art/cover.mockpic", "/kits/files?path=art/note.mocktext"] {
        assert_eq!(put(uri, "taken").await, StatusCode::BAD_REQUEST, "{uri}");
    }
    for name in ["art/note.mocktext", "art/other.mocktext", "art/cover.mockpic"] {
        assert_eq!(read(name), "original", "{name}");
    }
    assert_eq!(put("/kits/files?path=art/note.mocktext&document=art/note.mocktext", "saved").await, StatusCode::OK);
    assert_eq!(read("art/note.mocktext"), "saved");
    assert_eq!(put("/kits/files?path=art/new.mocktext", "made").await, StatusCode::OK);
    assert_eq!(read("art/new.mocktext"), "made");
    assert_eq!(put("/kits/files?path=art/new.mocktext", "again").await, StatusCode::BAD_REQUEST);
    assert_eq!(read("art/new.mocktext"), "made");
    // A new file may start its own folders; a save never does.
    assert_eq!(put("/kits/files?path=attachments/art/x.mockout", "made").await, StatusCode::OK);
    assert!(dir.path().join("attachments/art/x.mockout").is_file());
    assert_eq!(put("/kits/files?path=missing/x.mocktext&document=missing/x.mocktext", "x").await, StatusCode::BAD_REQUEST);
    assert!(!dir.path().join("missing").exists());
}

/// An editor saves by itself, over a file another program wrote: that file is kept as it was, once,
/// and a document made here has nothing to keep (document-data standard, D20).
#[tokio::test]
async fn the_file_an_editor_first_saves_over_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("art/note.mocktext"), b"as another program wrote it");
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None)]);
    let app = support::app(&kits);
    let put = |uri: &str, body: &'static str| {
        let (app, uri) = (app.clone(), api(uri));
        async move { send(&app, Request::builder().method("PUT").uri(&uri).body(Body::from(body)).unwrap()).await.status }
    };
    assert_eq!(put("/kits/files?path=art/note.mocktext&document=art/note.mocktext", "saved").await, StatusCode::OK);
    assert_eq!(put("/kits/files?path=art/note.mocktext&document=art/note.mocktext", "saved again").await, StatusCode::OK);
    assert_eq!(put("/kits/files?path=art/new.mocktext", "made").await, StatusCode::OK);
    assert_eq!(put("/kits/files?path=art/new.mocktext&document=art/new.mocktext", "changed").await, StatusCode::OK);

    let store = kition_document_store::DocumentStore::new(dir.path().canonicalize().unwrap());
    let originals = store.originals("art/note.mocktext").unwrap();
    let kept = originals.list().unwrap();
    assert_eq!(kept.iter().map(|kept| kept.name.as_str()).collect::<Vec<_>>(), ["note.mocktext"]);
    let copy = dir.path().join("copy.mocktext");
    originals.copy_to(&kept[0].sha256, &copy).unwrap();
    assert_eq!(std::fs::read_to_string(&copy).unwrap(), "as another program wrote it");
    assert_eq!(store.originals("art/new.mocktext").unwrap().list().unwrap(), []);
}

/// regressions/issue-encrypted-stored-data: the bytes of a save open only with a password, and the editor
/// says so: a copy of the file as it was would be readable by anybody (D21).
#[tokio::test]
async fn a_save_under_a_password_keeps_no_copy_of_the_file_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("note.mocktext"), b"as another program wrote it");
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None)]);
    let uri = api("/kits/files?path=note.mocktext&document=note.mocktext&protects=true");
    let saved = send(&support::app(&kits), Request::builder().method("PUT").uri(uri).body(Body::from("locked")).unwrap()).await;
    assert_eq!(saved.status, StatusCode::OK);
    assert_eq!(std::fs::read(dir.path().join("note.mocktext")).unwrap(), b"locked");
    let store = kition_document_store::DocumentStore::new(dir.path().canonicalize().unwrap());
    assert_eq!(store.originals("note.mocktext").unwrap().list().unwrap(), []);
}

/// A save that cannot keep the file as it was still saves: the work in the editor is the person's
/// newest.
#[tokio::test]
async fn a_save_goes_on_when_the_original_cannot_be_kept() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("note.mocktext"), b"original");
    write(&dir.path().join(".kition"), b"a file where the store's folder would be");
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None)]);
    let saved = Request::builder().method("PUT").uri(api("/kits/files?path=note.mocktext&document=note.mocktext")).body(Body::from("saved")).unwrap();
    assert_eq!(send(&support::app(&kits), saved).await.status, StatusCode::OK);
    assert_eq!(std::fs::read_to_string(dir.path().join("note.mocktext")).unwrap(), "saved");
}

/// Writing a large file to the disk takes a while: a change another program makes meanwhile is
/// found before the save takes the file's place, and the save loses nothing of it.
#[tokio::test]
async fn a_change_while_the_save_is_written_is_not_replaced() {
    static NOTE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    /// The file's version; the first time it is asked, another program changes the file just after.
    fn stamp_then_change(metadata: &std::fs::Metadata) -> String {
        static CHANGED: std::sync::Once = std::sync::Once::new();
        let stamp = kition_document_store::file_stamp(metadata);
        CHANGED.call_once(|| std::fs::write(NOTE.get().unwrap(), b"the agent's work").unwrap());
        stamp
    }
    let dir = tempfile::tempdir().unwrap();
    let note = NOTE.get_or_init(|| dir.path().join("note.mocktext"));
    write(note, b"as read");
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None)]);
    let stamp = kition_document_store::file_stamp(&std::fs::metadata(note).unwrap());
    let save = |of| {
        let expected = Some(ExpectedVersion { stamp: &stamp, of });
        kits.write_file("note.mocktext", b"mine", FileWrite::Save { document: "note.mocktext", expected, sha256: None, protects: false })
    };
    let refused = save(stamp_then_change).unwrap_err();
    assert!(refused.to_string().contains("changed since the editor read it"), "{refused}");
    assert_eq!(std::fs::read(note).unwrap(), b"the agent's work");
    // One that was moved away or deleted meanwhile is not made again unasked.
    std::fs::remove_file(note).unwrap();
    let refused = save(kition_document_store::file_stamp).unwrap_err();
    assert!(refused.to_string().contains("changed since the editor read it"), "{refused}");
    assert!(!note.exists());
}

#[test]
fn a_save_of_a_document_that_went_with_its_folder_is_refused_as_changed() {
    let dir = tempfile::tempdir().unwrap();
    let note = dir.path().join("notes/plan.mocktext");
    write(&note, b"as read");
    let kits = KitManager::new(Some(dir.path().to_path_buf()), vec![(&MOCK, None)]);
    let stamp = kition_document_store::file_stamp(&std::fs::metadata(&note).unwrap());
    std::fs::rename(dir.path().join("notes"), dir.path().join("archive")).unwrap();
    let expected = Some(ExpectedVersion { stamp: &stamp, of: kition_document_store::file_stamp });
    let save = |write| kits.write_file("notes/plan.mocktext", b"mine", write);
    let refused = save(FileWrite::Save { document: "notes/plan.mocktext", expected, sha256: None, protects: false }).unwrap_err();
    assert!(refused.to_string().contains("changed since the editor read it"), "{refused}");
    assert!(!dir.path().join("notes").exists());
    // The person kept the edits: a new file, its folder made again.
    save(FileWrite::New).unwrap();
    assert_eq!(std::fs::read(&note).unwrap(), b"mine");
}
