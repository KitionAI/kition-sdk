//! `kition template new`: a new document from a template, made by an installed kit's headless
//! executable (the mock kit, with `KITION_KIT_MOCK_TEMPLATES=1` set by a wrapper script, so its
//! `.mocktpl` is a template format written as its text format). The result is printed as JSON;
//! attachments and kept comments come back as a package; a new file that exists, a kit not
//! installed, a kit without the feature and a template the kit refuses each fail and write nothing.
//! Needs the mock kit built (`cargo build -p kition-kit-mock`); skipped locally with a note
//! without it, required in CI.
#![cfg(unix)]

mod support;

use std::path::{Path, PathBuf};

use kition_package::{Object, PackRequest, pack, unpack};
use serde_json::{Value, json};
use support::{kit_folder, kition, run, workspace_binary};

/// Installs the mock kit as `kit.<name>`, started through a script that sets `env` first.
fn install(home: &Path, dir: &Path, mock: &Path, name: &str, env: &str) {
    let mut manifest: Value =
        serde_json::from_slice(&std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../kition-kit-mock/kit.json")).unwrap()).unwrap();
    manifest["id"] = json!(format!("kit.{name}"));
    let script = format!("#!/bin/sh\n{env} exec '{}' \"$@\"\n", mock.display());
    let folder = kit_folder(dir, &format!("{name}-build"), &manifest, script.as_bytes());
    let (ok, _, err) = run(kition(home).args(["kit", "add"]).arg(&folder));
    assert!(ok, "{err}");
}

fn setup() -> Option<(tempfile::TempDir, PathBuf, PathBuf)> {
    let Some(mock) = workspace_binary("kition-kit-mock") else {
        eprintln!("skipped: build kition-kit-mock first (cargo build -p kition-kit-mock)");
        return None;
    };
    let dir = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let home = root.join("home");
    install(&home, &root, &mock, "mock", "KITION_KIT_MOCK_TEMPLATES=1");
    install(&home, &root, &mock, "plain", "KITION_KIT_MOCK_AS=kit.plain:mocktext");
    let work = root.join("work");
    std::fs::create_dir_all(work.join("templates")).unwrap();
    std::fs::create_dir_all(work.join("contracts")).unwrap();
    Some((dir, home, work))
}

#[test]
fn template_new_makes_the_document_and_prints_the_result() {
    let Some((_dir, home, work)) = setup() else { return };
    std::fs::write(work.join("templates/lease.mocktpl"), "Terms\nMACRO\nEnd").unwrap();
    let (ok, out, err) = run(kition(&home)
        .args(["template", "new", "mock", "templates/lease.mocktpl", "contracts/flat.mocktext", "--author", "Ada", "--title", "Flat 4"])
        .current_dir(&work));
    assert!(ok, "{out}{err}");
    let result: Value = serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}"));
    assert_eq!(result["name"], "flat.mocktext");
    assert_eq!(result["format"], "mock.text");
    assert_eq!(result["lossy"][0]["code"], "macros_dropped", "{result}");
    assert!(result["version"].as_str().is_some_and(|version| !version.is_empty()), "{result}");
    assert_eq!(result["assets"], json!({ "copied": [], "missing": [] }));
    assert!(result.get("docId").is_none() && result.get("id").is_none(), "no id is reported (TP3): {result}");
    assert_eq!(std::fs::read_to_string(work.join("contracts/flat.mocktext")).unwrap(), "Terms\nEnd");

    // Attachments from the template's package and from --assets, comments kept: a package.
    let hash = |bytes: &[u8]| {
        use sha2::Digest;
        hex::encode(sha2::Sha256::digest(bytes))
    };
    let (logo, photo) = (hash(b"logo"), hash(b"photo"));
    let comments = json!({
        "format": "kition-comments/1", "role": "home", "file": { "sha256": "0".repeat(64) },
        "threads": [{ "id": "thread:1", "anchor": { "ids": ["root"] }, "resolved": false, "comments": [{ "id": "comment:1", "author": "Ada", "body": "Check." }] }]
    });
    let package = |name: &str, document: &str, objects: &[(&String, &[u8])], comments: Option<&[u8]>| -> Vec<u8> {
        let objects: Vec<(String, Object)> =
            objects.iter().map(|(hash, bytes)| ((*hash).clone(), Object { bytes: bytes.to_vec(), mime: "image/png".into() })).collect();
        let objects = objects.iter().map(|(hash, object)| (hash.as_str(), object)).collect();
        pack(&PackRequest { kit: "kit.mock", file_name: name, document: document.as_bytes(), comments, objects }).unwrap()
    };
    let comments = serde_json::to_vec(&comments).unwrap();
    let body = format!("Head kition-asset:{logo} kition-asset:{photo}");
    std::fs::write(work.join("templates/head.mocktpl"), package("head.mocktpl", &body, &[(&logo, b"logo".as_slice())], Some(&comments))).unwrap();
    std::fs::write(work.join("templates/pictures.zip"), package("x.mocktext", "", &[(&photo, b"photo".as_slice())], None)).unwrap();
    let (ok, out, err) = run(kition(&home)
        .args(["template", "new", "kit.mock", "templates/head.mocktpl", "contracts/letter.mocktext", "--comments", "keep", "--assets"])
        .arg(work.join("templates/pictures.zip"))
        .current_dir(&work));
    assert!(ok, "{out}{err}");
    let result: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(result["assets"]["copied"].as_array().map(Vec::len), Some(2), "{result}");
    assert_eq!(result["assets"]["missing"], json!([]), "{result}");
    let written =
        unpack(&std::fs::read(work.join("contracts/letter.mocktext")).unwrap()).unwrap().expect("a package of the document and its attachments");
    assert_eq!(written.document, body.as_bytes());
    assert!(written.objects.len() == 2 && written.objects.contains_key(&logo) && written.objects.contains_key(&photo));
    assert!(written.comments.is_some(), "the kept comments part goes with the new document");
}

/// In a Kition workspace (a folder above the new file holds `.kition/`) the new document is settled
/// into it: its attachments go to `.kition/objects/`, one the workspace held already is neither
/// copied nor missing, and the new file is the plain document (KitTemplates 1.0 TA2, TA4, TA7).
#[test]
fn template_new_in_a_workspace_puts_the_attachments_into_its_store() {
    let Some((_dir, home, work)) = setup() else { return };
    let hash = |bytes: &[u8]| {
        use sha2::Digest;
        hex::encode(sha2::Sha256::digest(bytes))
    };
    let (logo, photo, absent) = (hash(b"logo"), hash(b"photo"), "e".repeat(64));
    let stored = |hash: &str| work.join(".kition/objects/sha256").join(&hash[..2]).join(hash);
    std::fs::create_dir_all(stored(&photo).parent().unwrap()).unwrap();
    std::fs::write(stored(&photo), b"photo").unwrap();
    let body = format!("Head kition-asset:{logo} kition-asset:{photo} kition-asset:{absent}");
    let object = |bytes: &[u8]| Object { bytes: bytes.to_vec(), mime: "image/png".into() };
    let (logo_object, photo_object) = (object(b"logo"), object(b"photo"));
    let template = pack(&PackRequest {
        kit: "kit.mock",
        file_name: "head.mocktpl",
        document: body.as_bytes(),
        comments: None,
        objects: vec![(&logo, &logo_object), (&photo, &photo_object)],
    })
    .unwrap();
    std::fs::write(work.join("templates/head.mocktpl"), template).unwrap();
    let (ok, out, err) =
        run(kition(&home).args(["template", "new", "mock", "templates/head.mocktpl", "contracts/letter.mocktext"]).current_dir(&work));
    assert!(ok, "{out}{err}");
    let result: Value = serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}"));
    assert_eq!(
        result["assets"]["copied"].as_array().map(|copied| copied.iter().map(|asset| asset["asset"].clone()).collect::<Vec<_>>()),
        Some(vec![json!(format!("kition-asset:{logo}"))]),
        "{result}"
    );
    assert_eq!(
        result["assets"]["missing"].as_array().map(|missing| missing.iter().map(|asset| asset["asset"].clone()).collect::<Vec<_>>()),
        Some(vec![json!(format!("kition-asset:{absent}"))]),
        "{result}"
    );
    assert_eq!(std::fs::read_to_string(work.join("contracts/letter.mocktext")).unwrap(), body, "the plain document");
    assert_eq!(std::fs::read(stored(&logo)).unwrap(), b"logo");
}

#[test]
fn template_new_refuses_and_writes_nothing() {
    let Some((_dir, home, work)) = setup() else { return };
    std::fs::write(work.join("templates/lease.mocktpl"), "Terms").unwrap();
    std::fs::write(work.join("templates/notes.txt"), "not the kit's").unwrap();
    std::fs::write(work.join("contracts/taken.mocktext"), "someone else's").unwrap();
    let new = |args: &[&str]| run(kition(&home).arg("template").arg("new").args(args).current_dir(&work));

    let (ok, _, err) = new(&["mock", "templates/lease.mocktpl", "contracts/taken.mocktext"]);
    assert!(!ok && err.contains("exists: a new document never replaces a file"), "{err}");
    assert_eq!(std::fs::read_to_string(work.join("contracts/taken.mocktext")).unwrap(), "someone else's");

    let (ok, _, err) = new(&["mock", "templates/notes.txt", "contracts/one.mocktext"]);
    assert!(!ok && err.contains("template_unsupported"), "{err}");
    let (ok, _, err) = new(&["plain", "templates/lease.mocktpl", "contracts/two.mocktext"]);
    assert!(!ok && err.contains("kit.plain makes no documents from templates"), "{err}");
    let (ok, _, err) = new(&["note", "templates/lease.mocktpl", "contracts/three.mocktext"]);
    assert!(!ok && err.contains("the kit note is not installed: kition kit install note"), "{err}");
    let (ok, _, err) = new(&["mock", "templates/absent.mocktpl", "contracts/four.mocktext"]);
    assert!(!ok && err.contains("the template templates/absent.mocktpl does not exist"), "{err}");
    for name in ["one", "two", "three", "four"] {
        assert!(!work.join(format!("contracts/{name}.mocktext")).exists(), "{name}");
    }

    // Mistakes in the arguments are the usage's.
    let (ok, _, err) = new(&["mock", "templates/lease.mocktpl"]);
    assert!(!ok && err.contains("give the kit, the template and the new file") && err.contains("kition template new --help"), "{err}");
    let (ok, _, err) = new(&["mock", "templates/lease.mocktpl", "contracts/five.mocktext", "--comments", "all"]);
    assert!(!ok && err.contains("--comments takes keep or drop"), "{err}");
    let (ok, out, _) = run(kition(&home).args(["template", "new", "--help"]));
    assert!(ok && out.starts_with("usage: kition template new"), "{out}");
    let (ok, out, _) = run(kition(&home).args(["template", "--help"]));
    assert!(ok && out.starts_with("usage: kition template <command>"), "{out}");
    let (ok, _, err) = run(kition(&home).args(["template", "neww"]));
    assert!(!ok && err.contains("did you mean `kition template new`?"), "{err}");
}
