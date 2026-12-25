//! The files the kits bring that not every document needs (docs/standards/kit-resources.md): got
//! with a kit or by `kition resources fetch`, once for all kits, checked against the kit's lock,
//! carried by `kit pack` and `kit add`, and removed by `kition resources clean` when no kit lists
//! them. A registry on loopback stands for npm.

mod support;

use std::path::Path;

use serde_json::{Value, json};
use support::{Entry, IndexBuilder, Server, archive, kition, manifest, package_json, publish, run, sha256};

const INTER: &[u8] = b"the bytes of a sans face";
const SERIF: &[u8] = b"the bytes of a serif face";
const PLAIN: (&str, &str) = ("@kition/resource-fonts-plain", "fonts/plain/Plain.ttf");
const BOOK: (&str, &str) = ("@kition/resource-fonts-book", "fonts/book/Book.ttf");

/// The lock of a kit that comes with the sans face and may ask for the serif one.
fn lock() -> Vec<u8> {
    let file = |(package, path): (&str, &str), bytes: &[u8], install: &str| json!({ "path": path, "sha256": sha256(bytes), "size": bytes.len(), "install": install, "from": format!("{package}@1.0.0") });
    serde_json::to_vec_pretty(&json!({ "format": 1, "files": [file(PLAIN, INTER, "kit"), file(BOOK, SERIF, "use")] })).unwrap()
}

fn kit(name: &str, version: &str, lock: &[u8]) -> Vec<u8> {
    let executable = format!("kition-{name}");
    let manifest = serde_json::to_vec_pretty(&manifest(name, version, "kition-kit/1", &format!("k{name}"), &executable)).unwrap();
    let package = format!("@kition/{name}-{}", kition_cli::home::platform());
    archive(&[
        Entry::File("package/package.json", &package_json(&package, version), 0o644),
        Entry::File("package/kit.json", &manifest, 0o644),
        Entry::File("package/resources.lock.json", lock, 0o644),
        Entry::File(&format!("package/{executable}{}", std::env::consts::EXE_SUFFIX), b"a program", 0o755),
    ])
}

fn editor(name: &str, version: &str, lock: &[u8]) -> Vec<u8> {
    let manifest = serde_json::to_vec_pretty(&manifest(name, version, "kition-kit/1", &format!("k{name}"), &format!("kition-{name}"))).unwrap();
    let top = format!("package/{name}-ui");
    archive(&[
        Entry::File("package/package.json", &package_json(&format!("@kition/{name}"), version), 0o644),
        Entry::File(&format!("{top}/index.html"), b"<!doctype html>", 0o644),
        Entry::File(&format!("{top}/kit.json"), &manifest, 0o644),
        Entry::File(&format!("{top}/resources.lock.json"), lock, 0o644),
        Entry::File(&format!("{top}/assets/main.js"), b"export {}", 0o644),
    ])
}

fn publish_resource(dir: &Path, (package, path): (&str, &str), bytes: &[u8]) {
    let packed = archive(&[
        Entry::File("package/package.json", &package_json(package, "1.0.0"), 0o644),
        Entry::File(&format!("package/{path}"), bytes, 0o644),
        Entry::File("package/fonts/LICENSE.txt", b"terms", 0o644),
    ]);
    publish(dir, package, "1.0.0", &packed);
}

/// A registry with `note` and `table`, which list the same files, and the packages of those.
struct Registry {
    server: Server,
    index: String,
    _dir: tempfile::TempDir,
}

impl Registry {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut builder = IndexBuilder::new();
        for name in ["note", "table"] {
            builder = builder.kit(dir.path(), name, &format!("k{name}"), &[("0.1.0", "kition-kit/1", kit(name, "0.1.0", &lock()))]);
            builder = builder.editor(dir.path(), name, "0.1.0", &editor(name, "0.1.0", &lock()), None);
        }
        let index = builder.write(dir.path()).display().to_string();
        Self { server: Server::start(dir.path()), index, _dir: dir }
    }

    fn with_files() -> Self {
        let registry = Self::new();
        publish_resource(&registry.server.dir, PLAIN, INTER);
        publish_resource(&registry.server.dir, BOOK, SERIF);
        registry
    }

    fn kition(&self, home: &Path, args: &[&str]) -> (bool, String, String) {
        let mut command = kition(home);
        command.env("KITION_NPM_REGISTRY", self.server.url("")).env("KITION_INDEX", &self.index).args(args);
        run(&mut command)
    }

    /// How often the package was asked for.
    fn asked(&self, (package, _): (&str, &str)) -> usize {
        self.server.seen.lock().unwrap().iter().filter(|path| path.contains(package.rsplit('/').next().unwrap())).count()
    }
}

fn file(home: &Path, bytes: &[u8]) -> std::path::PathBuf {
    home.join("resources/fonts").join(format!("{}.ttf", sha256(bytes)))
}

#[test]
fn what_a_kit_comes_with_is_got_once_for_all_kits_and_the_rest_when_asked_for() {
    let registry = Registry::with_files();
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let (ok, out, err) = registry.kition(home, &["kit", "install", "note", "table"]);
    assert!(ok && out.contains("installed the resources of note: 1 file ("), "{out}{err}");
    assert_eq!(std::fs::read(file(home, INTER)).unwrap(), INTER);
    assert!(!file(home, SERIF).exists(), "one that few documents need is not got with the kit");
    assert_eq!((registry.asked(PLAIN), registry.asked(BOOK)), (1, 0), "the second kit finds the first one's");

    let (ok, out, _) = registry.kition(home, &["resources", "list", "--json"]);
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert!(ok);
    assert_eq!(listed["files"][0]["path"], BOOK.1);
    assert_eq!((&listed["files"][0]["here"], &listed["files"][1]["here"]), (&json!(false), &json!(true)));
    assert_eq!(listed["files"][1]["kits"], json!(["note", "table"]));
    assert_eq!(listed["files"][1]["file"], format!("fonts/{}.ttf", sha256(INTER)));

    let (ok, out, err) = registry.kition(home, &["resources", "fetch", "kit.note"]);
    assert!(ok, "{out}{err}");
    assert_eq!(std::fs::read(file(home, SERIF)).unwrap(), SERIF);
    assert_eq!((registry.asked(PLAIN), registry.asked(BOOK)), (1, 1));

    // A file no kit lists goes, and one a kit still lists stays.
    std::fs::write(home.join("resources/unknown.bin"), b"left by a kit removed").unwrap();
    let (ok, _, _) = registry.kition(home, &["kit", "remove", "note"]);
    let (cleaned, out, err) = registry.kition(home, &["resources", "clean"]);
    assert!(ok && cleaned && out.starts_with("removed 1 file "), "{out}{err}");
    assert!(file(home, INTER).exists() && file(home, SERIF).exists());
    registry.kition(home, &["kit", "remove", "table"]);
    let (ok, out, err) = registry.kition(home, &["resources", "clean"]);
    assert!(ok && out.starts_with("removed 2 files "), "{out}{err}");
}

#[test]
fn a_kit_installs_without_its_resources_and_gets_them_later() {
    let registry = Registry::new();
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let (ok, out, err) = registry.kition(home, &["kit", "install", "note"]);
    assert!(ok && out.contains("installed note 0.1.0"), "the kit is there: {out}{err}");
    assert!(err.contains("some resources of note did not come") && err.contains("kition resources fetch note"), "{err}");

    // Another package under its name is none of the kit's.
    publish_resource(&registry.server.dir, PLAIN, b"the bytes of a sans fake");
    let (ok, _, err) = registry.kition(home, &["resources", "fetch", "note"]);
    assert!(!ok && err.contains("refused") && !file(home, INTER).exists(), "{err}");

    publish_resource(&registry.server.dir, PLAIN, INTER);
    publish_resource(&registry.server.dir, BOOK, SERIF);
    let (ok, out, err) = registry.kition(home, &["resources", "fetch", "--all"]);
    assert!(ok && file(home, INTER).exists() && file(home, SERIF).exists(), "{out}{err}");
    let (ok, _, err) = registry.kition(home, &["resources", "fetch", "slide"]);
    assert!(!ok && err.contains("slide is not installed"), "{err}");
}

#[test]
fn a_kit_carried_to_a_machine_without_a_network_brings_its_resources() {
    let registry = Registry::with_files();
    let (here, there, carried) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (ok, out, err) = registry.kition(here.path(), &["kit", "install", "note"]);
    assert!(ok, "{out}{err}");
    let out_dir = carried.path().display().to_string();
    let (ok, out, err) = registry.kition(here.path(), &["kit", "pack", "note", "--out", &out_dir]);
    assert!(ok, "{out}{err}");
    let archive = std::fs::read_dir(carried.path()).unwrap().next().unwrap().unwrap().path().display().to_string();

    let (ok, out, err) = run(kition(there.path()).args(["kit", "add", &archive]));
    assert!(ok, "{out}{err}");
    assert_eq!(std::fs::read(file(there.path(), INTER)).unwrap(), INTER);
    let folder = there.path().join("kits/note/0.1.0");
    assert!(folder.join("resources.lock.json").is_file() && !folder.join("resources").exists(), "kept once, for every kit");

    // Without what it comes with, the archive would be no use there.
    std::fs::remove_file(file(here.path(), INTER)).unwrap();
    let (ok, _, err) = registry.kition(here.path(), &["kit", "pack", "note", "--out", &out_dir]);
    assert!(!ok && err.contains("kition resources fetch note"), "{err}");
}

#[test]
fn editors_are_written_for_a_web_server_with_every_file_they_share_once() {
    let registry = Registry::with_files();
    let (home, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let site = out.path().join("kits");
    let folder = site.display().to_string();
    let (ok, said, err) = registry.kition(home.path(), &["kit", "export", "note", "table@0.1.0", "--out", &folder]);
    assert!(ok, "{said}{err}");
    for kit in ["note-ui", "table-ui"] {
        assert!(site.join(kit).join("index.html").is_file() && site.join(kit).join("assets/main.js").is_file(), "{kit}");
        assert!(!site.join(kit).join("resources").exists(), "{kit}: the files are shared");
    }
    let names = |folder: &Path| {
        let mut names: Vec<String> = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    };
    let mut files = [INTER, SERIF].map(|bytes| format!("{}.ttf", sha256(bytes))).to_vec();
    files.sort();
    assert_eq!((names(&site), names(&site.join("resources/fonts"))), (vec!["note-ui".into(), "resources".into(), "table-ui".into()], files));
    assert_eq!(names(&site.join("resources")), ["fonts"], "a folder for each kind");
    let (ok, _, err) = registry.kition(home.path(), &["kit", "export", "note", "--out", &folder]);
    assert!(!ok && err.contains("is there already"), "{err}");
}
