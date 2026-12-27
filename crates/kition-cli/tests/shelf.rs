//! A host with its own editors and the kits' programs on the machine (`kition_cli::shelf`, Kition
//! Desktop's Settings, Kits): the state it shows, and downloading, updating and removing a program,
//! against an npm registry served on loopback.

mod support;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kition_cli::home::{Home, platform};
use kition_cli::index::Archive;
use kition_cli::shelf::{HostKit, Shelf, ShelfKit, ShelfState, Standing};
use kition_cli::store::Store;
use kition_resources::Lock;
use kition_resources::registry::{Registries, tarball_path};
use semver::Version;
use serde_json::{Value, json};
use support::{Entry, Server, archive, integrity, kit_archive, manifest, package_json, publish, sha256};

const P: &str = "kition-kit/1";

/// The state once `ready` says so of it.
fn when(shelf: &Shelf, ready: impl Fn(&ShelfState) -> bool) -> ShelfState {
    let start = Instant::now();
    loop {
        let state = shelf.state();
        if ready(&state) {
            return state;
        }
        assert!(start.elapsed() < Duration::from_secs(30), "it never came: {state:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn kit(state: &ShelfState, name: &str) -> ShelfKit {
    state.kits.iter().find(|kit| kit.kit == name).unwrap().clone()
}

fn settled(state: &ShelfState) -> bool {
    !state.kits.iter().any(|kit| matches!(kit.standing, Standing::Waiting | Standing::Downloading { .. }))
}

/// A registry on loopback and a Kition home.
struct Machine {
    server: Server,
    served: PathBuf,
    home: Home,
    _dir: tempfile::TempDir,
}

impl Machine {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let served = dir.path().join("served");
        std::fs::create_dir_all(&served).unwrap();
        Self { server: Server::start(&served), served, home: Home::at(dir.path().join("home")), _dir: dir }
    }

    /// `bytes` published as the program of `name` at `version`, and the host's pin of it.
    fn pin(&self, name: &str, version: &str, bytes: &[u8]) -> HostKit {
        let package = format!("@kition/{name}-{}", platform());
        publish(&self.served, &package, version, bytes);
        let program = Archive { package, size: bytes.len() as u64, integrity: integrity(bytes) };
        HostKit {
            name: name.to_owned(),
            version: Version::parse(version).unwrap(),
            protocol: P.to_owned(),
            programs: BTreeMap::from([(platform(), program)]),
            lock: None,
        }
    }

    /// The same of a program that is its version's text.
    fn kit(&self, name: &str, version: &str) -> HostKit {
        self.pin(name, version, &kit_archive(name, version, P, &format!("k{name}"), &format!("kition-{name}"), version.as_bytes()))
    }

    fn shelf(&self, kits: Vec<HostKit>) -> Shelf {
        Shelf::new(self.home.clone(), Registries(vec![self.server.url("")]), kits)
    }

    fn store(&self) -> Store {
        Store::new(self.home.clone())
    }
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// A program comes at the version of the host's editor; the next version of the host updates it and
/// keeps the new one alone; removing it leaves the kit to be downloaded again.
#[test]
fn a_program_follows_the_hosts_editor() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("table", "0.1.0"), machine.kit("note", "0.1.0")]);
    let state = shelf.state();
    assert_eq!(state.kits.iter().map(|kit| kit.kit.as_str()).collect::<Vec<_>>(), ["table", "note"], "the host's order");
    let note = kit(&state, "note");
    assert_eq!((note.standing, note.wanted.as_str(), note.in_use, note.size), (Standing::Absent, "0.1.0", None, 0));
    assert!(note.download_size.unwrap() > 0, "known without the network");

    assert_eq!(shelf.install("note"), Ok(true));
    let state = when(&shelf, |state| kit(state, "note").standing == Standing::Ready);
    let note = kit(&state, "note");
    assert_eq!(note.in_use.as_deref(), Some("0.1.0"));
    assert!(note.size > 0 && state.storage.kits == note.size, "{state:?}");
    let used = machine.store().kit("note").unwrap();
    assert_eq!(std::fs::read(&used.in_use().unwrap().executable).unwrap(), b"0.1.0", "`kition` uses the same program");
    assert_eq!(shelf.install("note"), Ok(false), "it is there");
    assert_eq!(kit(&state, "table").standing, Standing::Absent);

    let updated = machine.shelf(vec![machine.kit("note", "0.2.0")]);
    let state = updated.state();
    assert_eq!((kit(&state, "note").standing, kit(&state, "note").in_use.as_deref()), (Standing::Outdated, Some("0.1.0")));
    assert_eq!(updated.install("note"), Ok(true));
    when(&updated, |state| kit(state, "note").in_use.as_deref() == Some("0.2.0") && settled(state));
    assert_eq!(names(&machine.home.kits().join("note")), ["0.2.0"], "the version before is gone");

    // The host before the update leaves the newer one alone.
    assert_eq!(kit(&shelf.state(), "note").standing, Standing::Ready);
    assert_eq!(shelf.install("note"), Ok(false));

    assert_eq!(updated.remove("note"), Ok(true));
    assert_eq!(updated.remove("note"), Ok(false));
    let state = updated.state();
    assert_eq!((kit(&state, "note").standing, state.storage.kits), (Standing::Absent, 0));
    assert_eq!(names(&machine.home.tmp()), Vec::<String>::new());
}

/// What is left of a kit without a program is `kition gateway`'s editor: it takes room, and goes too.
#[test]
fn the_rest_of_a_kit_is_removed_with_no_program_left() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    let editor = machine.home.kits().join("note/ui/0.1.0");
    std::fs::create_dir_all(&editor).unwrap();
    std::fs::write(editor.join("index.html"), "an editor").unwrap();
    let note = kit(&shelf.state(), "note");
    assert_eq!((note.standing, note.size), (Standing::Absent, 9));
    assert_eq!(shelf.remove("note"), Ok(true));
    assert_eq!((kit(&shelf.state(), "note").size, names(&machine.home.kits())), (0, Vec::new()));
}

/// What no kition puts in a kit's folder is somebody's: it stays, and the kit too until it is elsewhere.
#[test]
fn a_file_of_somebodys_in_a_kits_folder_is_not_removed() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    let folder = machine.home.kits().join("note");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("mine.txt"), "mine").unwrap();
    let why = shelf.remove("note").unwrap_err();
    assert!(why.contains("mine.txt"), "{why}");
    assert_eq!(std::fs::read_to_string(folder.join("mine.txt")).unwrap(), "mine");
    std::fs::rename(folder.join("mine.txt"), machine.home.root().join("mine.txt")).unwrap();
    // What the system leaves in a folder is nobody's.
    for name in [".DS_Store", "._pinned", "desktop.ini", "Thumbs.db"] {
        std::fs::write(folder.join(name), "the system's").unwrap();
    }
    assert_eq!(shelf.remove("note"), Ok(true));
}

/// The files that come with a kit are there before the kit is, which lists them: they are not taken for
/// files nobody lists.
#[test]
fn files_on_their_way_to_a_kit_are_not_removed() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    let sharing = machine.home.share_resources().unwrap();
    let (cleaned, wait) = std::sync::mpsc::channel();
    std::thread::spawn(move || cleaned.send(shelf.clean()));
    assert!(wait.recv_timeout(Duration::from_millis(500)).is_err(), "it did not wait");
    drop(sharing);
    assert_eq!(wait.recv_timeout(Duration::from_secs(30)).unwrap(), Ok((0, 0)));
}

/// The version a person chose with `kition kit install <kit>@<version>` stays.
#[test]
fn a_pinned_program_is_left_as_it_is() {
    let machine = Machine::new();
    let earlier = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    earlier.install("note").unwrap();
    when(&earlier, |state| kit(state, "note").standing == Standing::Ready);
    machine.store().pin("note", Some(&Version::new(0, 1, 0))).unwrap();

    let shelf = machine.shelf(vec![machine.kit("note", "0.2.0")]);
    let note = kit(&shelf.state(), "note");
    assert_eq!((note.standing, note.pinned, note.in_use.as_deref()), (Standing::Ready, true, Some("0.1.0")));
    assert!(shelf.install("note").unwrap_err().contains("stays at 0.1.0"));
    assert_eq!(names(&machine.home.kits().join("note")), ["0.1.0", "pinned"]);
}

/// Several downloads run at once and all of them end; each starts once.
#[test]
fn several_programs_are_downloaded_together() {
    let machine = Machine::new();
    let every: Vec<String> = (0..7).map(|at| format!("kit{at}")).collect();
    let shelf = machine.shelf(every.iter().map(|name| machine.kit(name, "0.1.0")).collect());
    let started: Vec<bool> = every.iter().map(|name| shelf.install(name).unwrap()).collect();
    assert_eq!(started, vec![true; 7]);
    let state = when(&shelf, settled);
    assert!(state.kits.iter().all(|kit| kit.standing == Standing::Ready), "{state:?}");
}

/// What cannot be had says why: no program for this machine, a protocol this library does not speak, a
/// package that is not the pinned one, a registry that is gone. The failure stands until the next try,
/// and nothing is left behind.
#[test]
fn what_cannot_be_had_says_why() {
    let machine = Machine::new();
    let elsewhere = HostKit { programs: BTreeMap::new(), ..machine.kit("sheet", "0.1.0") };
    let foreign = HostKit { protocol: "kition-kit/9".to_owned(), ..machine.kit("note", "0.1.0") };
    let shelf = machine.shelf(vec![elsewhere, foreign, machine.kit("table", "0.1.0")]);
    let state = shelf.state();
    assert_eq!((kit(&state, "sheet").download_size, kit(&state, "note").download_size), (None, None));
    assert!(shelf.install("sheet").unwrap_err().contains("no program for"));
    assert!(shelf.install("note").unwrap_err().contains("no program for"));
    assert!(shelf.install("film").unwrap_err().contains("no kit named `film`"));
    assert!(shelf.remove("film").is_err());

    // The registry serves other bytes than the pin says.
    let file = machine.served.join(tarball_path(&format!("@kition/table-{}", platform()), "0.1.0").trim_start_matches('/'));
    let good = std::fs::read(&file).unwrap();
    std::fs::write(&file, vec![0; good.len()]).unwrap();
    shelf.install("table").unwrap();
    let state = when(&shelf, settled);
    assert!(matches!(&kit(&state, "table").standing, Standing::Failed { why } if why.contains("integrity")), "{state:?}");
    std::fs::remove_file(&file).unwrap();
    assert_eq!(shelf.install("table"), Ok(true), "another try");
    let state = when(&shelf, settled);
    assert!(matches!(&kit(&state, "table").standing, Standing::Failed { why } if why.contains("could not be downloaded")), "{state:?}");
    assert_eq!((names(&machine.home.kits()), names(&machine.home.tmp())), (vec![], vec![]));
    std::fs::write(&file, good).unwrap();
    shelf.install("table").unwrap();
    when(&shelf, |state| kit(state, "table").standing == Standing::Ready);
}

fn lock(files: &[(&str, &[u8])]) -> Vec<u8> {
    let files: Vec<Value> = files
        .iter()
        .map(|(path, bytes)| {
            json!({ "path": path, "sha256": sha256(bytes), "size": bytes.len(), "install": "use", "license": { "id": "OFL-1.1", "text": "OFL.txt" } })
        })
        .collect();
    serde_json::to_vec(&json!({ "format": 1, "files": files })).unwrap()
}

/// The shared files are those the host's editors and the installed programs list, each once; only
/// what neither lists is removed.
#[test]
fn shared_files_are_listed_once_and_only_unlisted_ones_are_removed() {
    let machine = Machine::new();
    let (sans, serif, old): (&[u8], &[u8], &[u8]) = (b"a sans face", b"a serif face", b"a face of before");
    let program = archive(&[
        Entry::File("package/package.json", &package_json(&format!("@kition/table-{}", platform()), "0.1.0"), 0o644),
        Entry::File("package/kit.json", &serde_json::to_vec(&manifest("table", "0.1.0", P, "ktable", "kition-table")).unwrap(), 0o644),
        Entry::File("package/resources.lock.json", &lock(&[("fonts/a/Serif.ttf", serif)]), 0o644),
        Entry::File(&format!("package/kition-table{}", std::env::consts::EXE_SUFFIX), b"a program", 0o755),
    ]);
    let home = machine.home.clone();
    let fonts = home.resources().join("fonts");
    std::fs::create_dir_all(&fonts).unwrap();
    for bytes in [sans, serif, old] {
        std::fs::write(fonts.join(format!("{}.ttf", sha256(bytes))), bytes).unwrap();
    }
    let missing: &[u8] = b"a face not here";
    let listed = Lock::parse(&String::from_utf8(lock(&[("fonts/a/Sans.ttf", sans), ("fonts/a/Mono.ttf", missing)])).unwrap()).unwrap();
    let kits = vec![
        HostKit { lock: Some(listed.clone()), ..machine.kit("note", "0.1.0") },
        HostKit { lock: Some(listed), ..machine.pin("table", "0.1.0", &program) },
    ];
    let shelf = machine.shelf(kits);
    shelf.install("table").unwrap();
    let state = when(&shelf, |state| kit(state, "table").standing == Standing::Ready);
    assert_eq!((state.storage.resources, state.storage.unused), ((sans.len() + serif.len() + old.len()) as u64, old.len() as u64));

    let row = |path: Option<&str>, here: bool, kits: &[&str]| {
        (path.map(str::to_owned), here, kits.iter().map(|kit| (*kit).to_owned()).collect(), path.map(|_| "OFL-1.1".to_owned()))
    };
    let rows: Vec<_> = shelf.files().into_iter().map(|file| (file.path, file.here, file.kits, file.license)).collect();
    assert_eq!(
        rows,
        vec![
            row(Some("fonts/a/Mono.ttf"), false, &["note", "table"]),
            row(Some("fonts/a/Sans.ttf"), true, &["note", "table"]),
            row(Some("fonts/a/Serif.ttf"), true, &["table"]),
            row(None, true, &[]),
        ]
    );
    assert_eq!(shelf.clean(), Ok((1, old.len() as u64)));
    assert_eq!(names(&fonts).len(), 2);

    // A lock that cannot be read may list any file: nothing is removed.
    std::fs::write(fonts.join("left.ttf"), b"?").unwrap();
    std::fs::write(home.kits().join("table/0.1.0/resources.lock.json"), "{").unwrap();
    assert!(shelf.clean().is_err());
    assert_eq!(names(&fonts).len(), 3);
}

/// The state as the page reads it.
#[test]
fn the_state_is_plain_json() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    let state = serde_json::to_value(shelf.state()).unwrap();
    assert_eq!(state["storage"], json!({ "kits": 0, "resources": 0, "unused": 0 }));
    let size = state["kits"][0]["downloadSize"].clone();
    assert_eq!(
        state["kits"][0],
        json!({ "kit": "note", "wanted": "0.1.0", "inUse": null, "pinned": false, "size": 0, "downloadSize": size, "state": "absent" })
    );
}

/// A `kition` that does not know the host's file upgrades the kits, which deletes the version the host
/// wants: a newer one that came is used, and one that is gone comes again.
#[test]
fn a_program_another_kition_deleted_comes_again() {
    let machine = Machine::new();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    shelf.install("note").unwrap();
    when(&shelf, |state| kit(state, "note").standing == Standing::Ready);
    let folder = machine.home.kits().join("note");
    std::fs::rename(folder.join("0.1.0"), machine.home.tmp().join("aside")).unwrap();
    machine.shelf(vec![machine.kit("note", "0.2.0")]).install("note").unwrap();
    let state = when(&shelf, |state| kit(state, "note").in_use.is_some());
    assert_eq!((kit(&state, "note").standing, kit(&state, "note").in_use.as_deref()), (Standing::Ready, Some("0.2.0")));

    std::fs::remove_dir_all(folder.join("0.2.0")).unwrap();
    let shelf = machine.shelf(vec![machine.kit("note", "0.1.0")]);
    assert_eq!(kit(&shelf.state(), "note").standing, Standing::Absent);
    assert_eq!(shelf.install("note"), Ok(true));
    let state = when(&shelf, |state| kit(state, "note").standing == Standing::Ready);
    assert_eq!(kit(&state, "note").in_use.as_deref(), Some("0.1.0"));
}
