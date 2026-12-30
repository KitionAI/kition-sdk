//! The kit store against a kit index and an npm registry served on loopback: installs check the
//! size, the integrity, that the package is the one the index names, and the unpacked kit.json, refuse archives that write outside the kit's folder or hold links,
//! leave nothing behind when they fail, survive two processes installing at once, refuse kits of
//! another protocol, and see kits another program put in place.

mod support;

use std::path::Path;

use kition_cli::editors::Editors;
use kition_cli::home::Home;
use kition_cli::index::{self, Freshness, Loaded, Source};
use kition_cli::store::{Outcome, Store};
use kition_resources::registry::Registries;
use semver::Version;
use support::{Entry, IndexBuilder, Server, archive, integrity, kit_archive, manifest, package_json};

const P: &str = "kition-kit/1";

/// The index at `location`, its packages from `registry` only.
fn load(home: &Home, location: String, registry: &Server) -> Loaded {
    let mut loaded = index::load(home, &Source { location }, Freshness::Now).unwrap();
    loaded.registries = Registries(vec![registry.url("")]);
    loaded
}

/// The names in `kits/<kit>/` and in `tmp/`, so a test sees exactly what an install left.
fn contents(path: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(path).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

#[test]
fn installs_upgrades_and_removes_over_http() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    IndexBuilder::new()
        .kit(&served, "fake", "kfake", &[("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"one"))])
        .write(&served);
    let server = Server::start(&served);
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let loaded = load(&home, server.url("kits-index.json"), &server);

    let (name, outcome) = store.install(&loaded, "fake", None).unwrap();
    assert_eq!((name.as_str(), outcome), ("fake", Outcome::Installed(Version::new(0, 1, 0))));
    let kit = store.kit("fake").unwrap();
    let in_use = kit.in_use().unwrap();
    assert_eq!(std::fs::read(&in_use.executable).unwrap(), b"one");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&in_use.executable).unwrap().permissions().mode() & 0o111, 0o111, "the executable runs");
    }
    assert_eq!(store.install(&loaded, "kit.fake", None).unwrap().1, Outcome::Present(Version::new(0, 1, 0)));

    IndexBuilder::new()
        .kit(
            &served,
            "fake",
            "kfake",
            &[
                ("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"one")),
                ("0.2.0", P, kit_archive("fake", "0.2.0", P, "kfake", "kition-fake", b"two")),
            ],
        )
        .write(&served);
    let loaded = load(&home, server.url("kits-index.json"), &server);
    assert_eq!(store.install(&loaded, "fake", None).unwrap().1, Outcome::Installed(Version::new(0, 2, 0)));
    assert_eq!(store.kit("fake").unwrap().in_use().unwrap().version, Version::new(0, 2, 0), "the newest is in use");
    store.pin("fake", Some(&Version::new(0, 1, 0))).unwrap();
    assert_eq!(store.kit("fake").unwrap().in_use().unwrap().version, Version::new(0, 1, 0), "a pinned version is in use");
    store.pin("fake", None).unwrap();
    assert_eq!(store.prune("fake"), vec![Version::new(0, 1, 0)]);
    assert_eq!(contents(&home.kits().join("fake")), vec!["0.2.0"]);

    assert_eq!(store.remove("fake").unwrap(), vec![Version::new(0, 2, 0)]);
    assert!(store.kit("fake").is_none() && contents(&home.kits()).is_empty());
    assert!(contents(&home.tmp()).is_empty(), "nothing is left in tmp/: {:?}", contents(&home.tmp()));
    assert!(store.remove("fake").unwrap_err().contains("not installed"));
}

/// Whatever changes a kit's versions, its pin or its editors waits for the program that holds the kit.
#[test]
fn every_change_of_a_kit_waits_for_the_program_that_holds_it() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let program = |version: &str| kit_archive("fake", version, P, "kfake", "kition-fake", version.as_bytes());
    IndexBuilder::new()
        .kit(&served, "fake", "kfake", &[("0.1.0", P, program("0.1.0")), ("0.2.0", P, program("0.2.0"))])
        .editor(&served, "fake", "0.2.0", &support::editor_archive("fake", "0.2.0"), None)
        .write(&served);
    let server = Server::start(&served);
    let added = dir.path().join("added");
    std::fs::create_dir_all(&added).unwrap();
    std::fs::write(added.join("kit.json"), manifest("fake", "0.3.0", P, "kfake", "kition-fake").to_string()).unwrap();
    std::fs::write(added.join(kition_cli::home::executable_name("kition-fake")), b"three").unwrap();
    let home = Home::at(dir.path().join("home"));
    let loaded = std::sync::Arc::new(load(&home, server.url("kits-index.json"), &server));
    let (one, two) = (Version::new(0, 1, 0), Version::new(0, 2, 0));
    let store = Store::new(home);
    store.install(&loaded, "fake", Some(&one)).unwrap();

    type Change = (&'static str, Box<dyn FnOnce(&Store) -> Result<(), String> + Send>);
    let (install, editor) = (std::sync::Arc::clone(&loaded), std::sync::Arc::clone(&loaded));
    let (newer, its_editor) = (two.clone(), two.clone());
    let changes: Vec<Change> = vec![
        ("install", Box::new(move |store: &Store| store.install(&install, "fake", Some(&newer)).map(|_| ()))),
        ("editor", Box::new(move |store: &Store| Editors::new(store.clone()).install(&editor, "fake", &its_editor, &mut |_, _| {}).map(|_| ()))),
        ("add", Box::new(move |store: &Store| store.add(&added).map(|_| ()))),
        ("pin", Box::new(move |store: &Store| store.pin("fake", Some(&two)))),
        ("prune", Box::new(|store: &Store| if store.prune("fake").len() == 2 { Ok(()) } else { Err("0.1.0 and 0.3.0 go".to_owned()) })),
        ("remove", Box::new(|store: &Store| store.remove("fake").map(|_| ()))),
    ];
    for (name, change) in changes {
        let held = store.hold("fake", &mut || panic!("nobody else holds it")).unwrap();
        let (ended, waits) = std::sync::mpsc::channel();
        let other = store.clone();
        std::thread::spawn(move || ended.send(change(&other)));
        assert!(waits.recv_timeout(std::time::Duration::from_millis(400)).is_err(), "{name} did not wait");
        drop(held);
        waits.recv_timeout(std::time::Duration::from_secs(60)).unwrap().unwrap_or_else(|why| panic!("{name}: {why}"));
    }
    assert!(store.kit("fake").is_none());
}

/// The files a kit is carried with are in the home before the kit is, which lists them: it is not added while
/// the files no kit lists are removed.
#[test]
fn a_kit_is_added_after_the_files_no_kit_lists_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let folder = support::kit_folder(dir.path(), "carried", &manifest("fake", "0.1.0", P, "kfake", "kition-fake"), b"a program");
    let cleaning = home.clean_resources().unwrap().expect("this disk has locks");
    let (ended, waits) = std::sync::mpsc::channel();
    let other = store.clone();
    std::thread::spawn(move || ended.send(other.add(&folder).map(|_| ())));
    let early = waits.recv_timeout(std::time::Duration::from_secs(1));
    assert!(early.is_err() && store.kit("fake").is_none(), "it did not wait: {early:?}");
    drop(cleaning);
    waits.recv_timeout(std::time::Duration::from_secs(60)).unwrap().unwrap();
    assert!(store.kit("fake").is_some());
}

/// What is held is a kit: a name that is a path makes no file elsewhere.
#[test]
fn only_a_kits_name_is_held() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(Home::at(dir.path().join("home")));
    for name in ["../../outside", "", "a/b", "Fake", ".."] {
        assert!(store.hold(name, &mut || {}).unwrap_err().contains("no kit's name"), "{name}");
    }
    assert!(contents(dir.path()).is_empty(), "{:?}", contents(dir.path()));
}

/// Each bad archive is refused, and leaves no version in `kits/` and nothing in `tmp/`.
#[test]
fn refuses_bad_archives_and_leaves_nothing_behind() {
    let good = || kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"x");
    let json = |name: &str, version: &str| serde_json::to_vec(&manifest(name, version, P, "kfake", "kition-fake")).unwrap();
    let exe = format!("package/kition-fake{}", std::env::consts::EXE_SUFFIX);
    let package = format!("@kition/fake-{}", kition_cli::home::platform());
    let npm = package_json(&package, "0.1.0");
    let top = || Entry::File("package/package.json", &npm, 0o644);
    // Each case: its name, the package, the size and integrity the index gives instead of the
    // package's own, and what the refusal says.
    type Case<'a> = (&'a str, Vec<u8>, Option<(u64, String)>, &'a str);
    let cases: Vec<Case> = vec![
        ("integrity", good(), Some((good().len() as u64, integrity(b"other bytes"))), "has the integrity"),
        ("size", good(), Some((good().len() as u64 - 1, integrity(&good()))), "larger than"),
        (
            "escape",
            archive(&[top(), Entry::File("package/kit.json", &json("fake", "0.1.0"), 0o644), Entry::RawPath("../escaped", b"x")]),
            None,
            "outside",
        ),
        (
            "link",
            archive(&[top(), Entry::File("package/kit.json", &json("fake", "0.1.0"), 0o644), Entry::Symlink(&exe, "/bin/sh")]),
            None,
            "not a file or folder",
        ),
        ("id", archive(&[top(), Entry::File("package/kit.json", &json("other", "0.1.0"), 0o644), Entry::File(&exe, b"x", 0o755)]), None, "kit.other"),
        (
            "version",
            archive(&[top(), Entry::File("package/kit.json", &json("fake", "9.9.9"), 0o644), Entry::File(&exe, b"x", 0o755)]),
            None,
            "version 9.9.9",
        ),
        ("executable", archive(&[top(), Entry::File("package/kit.json", &json("fake", "0.1.0"), 0o644)]), None, "no kition-fake"),
        // The store does not read one of this size, so the kit would be there and never be found.
        (
            "manifest",
            archive(&[
                top(),
                Entry::File("package/kit.json", &[json("fake", "0.1.0"), vec![b' '; 16 * 1024 * 1024]].concat(), 0o644),
                Entry::File(&exe, b"x", 0o755),
            ]),
            None,
            "its kit.json cannot be read: it is too large",
        ),
        (
            "another package",
            archive(&[
                Entry::File("package/package.json", &package_json("@kition/other", "0.1.0"), 0o644),
                Entry::File("package/kit.json", &json("fake", "0.1.0"), 0o644),
                Entry::File(&exe, b"x", 0o755),
            ]),
            None,
            "its package.json is @kition/other@0.1.0",
        ),
        (
            "not an npm package",
            archive(&[
                Entry::File("kit.json", &json("fake", "0.1.0"), 0o644),
                Entry::File(&format!("kition-fake{}", std::env::consts::EXE_SUFFIX), b"x", 0o755),
            ]),
            None,
            "not an npm package",
        ),
        ("gzip", b"not an archive at all".to_vec(), None, "archive"),
    ];
    for (case, bytes, listed, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let served = dir.path().join("served");
        std::fs::create_dir_all(&served).unwrap();
        let index = IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", P, bytes)]).write(&served);
        if let Some((size, claimed)) = listed {
            let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&index).unwrap()).unwrap();
            let archive = &mut value["kits"]["fake"]["versions"]["0.1.0"]["platforms"][kition_cli::home::platform()];
            archive["size"] = size.into();
            archive["integrity"] = claimed.into();
            std::fs::write(&index, value.to_string()).unwrap();
        }
        let server = Server::start(&served);
        let home = Home::at(dir.path().join("home"));
        let store = Store::new(home.clone());
        let error = store.install(&load(&home, index.display().to_string(), &server), "fake", None).unwrap_err();
        assert!(error.contains(expected), "{case}: {error}");
        assert!(store.kit("fake").is_none(), "{case}");
        assert!(contents(&home.kits().join("fake")).is_empty(), "{case}: {:?}", contents(&home.kits().join("fake")));
        assert!(contents(&home.tmp()).is_empty(), "{case}: {:?}", contents(&home.tmp()));
        assert!(!dir.path().join("escaped").exists() && !home.root().join("escaped").exists(), "{case}");
    }
}

#[test]
fn refuses_kits_of_another_protocol_and_says_what_to_do() {
    let dir = tempfile::tempdir().unwrap();
    let index = IndexBuilder::new()
        .kit(
            dir.path(),
            "newer",
            "knewer",
            &[("1.0.0", "kition-kit/99", kit_archive("newer", "1.0.0", "kition-kit/99", "knewer", "kition-newer", b"x"))],
        )
        .kit(
            dir.path(),
            "mixed",
            "kmixed",
            &[
                ("1.0.0", P, kit_archive("mixed", "1.0.0", P, "kmixed", "kition-mixed", b"x")),
                ("2.0.0", "kition-kit/99", kit_archive("mixed", "2.0.0", "kition-kit/99", "kmixed", "kition-mixed", b"x")),
                ("0.1.0", "kition-kit/0", kit_archive("mixed", "0.1.0", "kition-kit/0", "kmixed", "kition-mixed", b"x")),
            ],
        )
        .write(dir.path());
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let server = Server::start(dir.path());
    let loaded = load(&home, index.display().to_string(), &server);
    let error = store.install(&loaded, "newer", None).unwrap_err();
    assert!(error.contains("kition-kit/99") && error.contains("install a version of the kit that speaks"), "{error}");
    assert_eq!(store.install(&loaded, "mixed", None).unwrap().1, Outcome::Installed(Version::new(1, 0, 0)), "the newest it can run");
    let error = store.install(&loaded, "mixed", Some(&Version::new(2, 0, 0))).unwrap_err();
    assert!(error.contains("kition-kit/99") && error.contains("install a version of the kit that speaks"), "{error}");
    let error = store.install(&loaded, "mixed", Some(&Version::new(0, 1, 0))).unwrap_err();
    assert!(error.contains("kition-kit/0") && error.contains("install a version of the kit that speaks"), "{error}");
    let error = store.install(&loaded, "missing", None).unwrap_err();
    assert!(error.contains("mixed, newer"), "{error}");
}

/// Several processes (here threads, each with its own store value) install the same version at
/// once: each succeeds, and one complete folder is installed.
#[test]
fn concurrent_installs_of_one_version_end_with_one_folder() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let big: Vec<u8> = (0..4_000_000u32).map(|n| (n % 251) as u8).collect();
    IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", &big))]).write(&served);
    let server = Server::start(&served);
    let home = Home::at(dir.path().join("home"));
    let loaded = load(&home, server.url("kits-index.json"), &server);
    let threads: Vec<_> = (0..4)
        .map(|_| {
            let (home, loaded) = (home.clone(), loaded.clone());
            std::thread::spawn(move || Store::new(home).install(&loaded, "fake", None).map(|(_, outcome)| outcome))
        })
        .collect();
    for thread in threads {
        assert_eq!(thread.join().unwrap().unwrap().version(), &Version::new(0, 1, 0));
    }
    let store = Store::new(home.clone());
    assert_eq!(contents(&home.kits().join("fake")), vec!["0.1.0"]);
    assert_eq!(std::fs::read(&store.kit("fake").unwrap().in_use().unwrap().executable).unwrap(), big);
    assert!(contents(&home.tmp()).is_empty(), "{:?}", contents(&home.tmp()));
}

/// A folder in a version's place that is not one, with a person's file in it: the version is installed there,
/// and the file is kept.
#[test]
fn what_is_in_the_place_of_a_version_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"x"))]).write(&served);
    let server = Server::start(&served);
    let home = Home::at(dir.path().join("home"));
    let loaded = load(&home, server.url("kits-index.json"), &server);
    let store = Store::new(home.clone());
    let place = home.kits().join("fake/0.1.0");

    // An empty one is nobody's loss.
    std::fs::create_dir_all(&place).unwrap();
    assert_eq!(store.install(&loaded, "fake", None).unwrap().1, Outcome::Installed(Version::new(0, 1, 0)));
    assert!(!home.root().join("kept").exists());

    for (at, mine) in ["mine", "mine again"].into_iter().enumerate() {
        std::fs::remove_file(place.join("kit.json")).unwrap();
        std::fs::create_dir_all(place.join("notes")).unwrap();
        std::fs::write(place.join("notes/mine.txt"), mine).unwrap();
        assert_eq!(store.install(&loaded, "fake", None).unwrap().1, Outcome::Installed(Version::new(0, 1, 0)));
        assert!(store.kit("fake").is_some() && !place.join("notes").exists());
        let mut kept: Vec<String> = contents(&home.root().join("kept"))
            .iter()
            .map(|name| std::fs::read_to_string(home.root().join("kept").join(name).join("notes/mine.txt")).unwrap())
            .collect();
        kept.sort();
        assert_eq!(kept, ["mine", "mine again"][..=at]);
        assert!(contents(&home.tmp()).is_empty(), "{:?}", contents(&home.tmp()));
    }

    // One that cannot be kept stays where it is.
    std::fs::remove_file(place.join("kit.json")).unwrap();
    std::fs::write(place.join("mine.txt"), "mine").unwrap();
    std::fs::remove_dir_all(home.root().join("kept")).unwrap();
    std::fs::write(home.root().join("kept"), "").unwrap();
    let error = store.install(&loaded, "fake", None).unwrap_err();
    assert!(error.contains("is in the way and cannot be moved to"), "{error}");
    assert_eq!(std::fs::read_to_string(place.join("mine.txt")).unwrap(), "mine");
}

/// The same folder beside a version that is complete: the kit is removed, and the file is kept, as is one in the
/// place of an editor. What has no version's name is somebody's too, and nothing is removed until it is elsewhere.
#[test]
fn what_is_in_the_place_of_a_version_is_kept_when_the_kit_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let (folder, kept) = (home.kits().join("fake"), home.root().join("kept"));
    let add = || {
        let kit = support::kit_folder(dir.path(), "carried", &manifest("fake", "0.2.0", P, "kfake", "kition-fake"), b"a program");
        store.add(&kit).unwrap();
    };
    let write = |path: &str| {
        std::fs::create_dir_all(folder.join(path).parent().unwrap()).unwrap();
        std::fs::write(folder.join(path), "mine").unwrap();
    };

    add();
    write("0.1.0/notes/mine.txt");
    write("ui/0.1.0/mine.txt");
    // An empty one is nobody's loss.
    std::fs::create_dir_all(folder.join("0.0.1")).unwrap();
    assert_eq!(store.remove("fake").unwrap(), [Version::new(0, 2, 0)]);
    assert!(!folder.exists() && contents(&home.tmp()).is_empty());
    let names = contents(&kept);
    assert!(names.len() == 2 && names[0].starts_with("fake-0.1.0-") && names[1].starts_with("fake-0.1.0-editor-"), "{names:?}");
    assert_eq!(std::fs::read_to_string(kept.join(&names[0]).join("notes/mine.txt")).unwrap(), "mine");
    assert_eq!(std::fs::read_to_string(kept.join(&names[1]).join("mine.txt")).unwrap(), "mine");

    add();
    write("ui/mine.txt");
    let refused = store.remove("fake").unwrap_err();
    assert!(refused.contains("mine.txt") && refused.contains("is not of fake"), "{refused}");
    assert!(store.kit("fake").is_some() && folder.join("ui/mine.txt").is_file());
    std::fs::remove_file(folder.join("ui/mine.txt")).unwrap();

    // One that cannot be kept stays where it is, and the kit with it.
    write("0.1.0/mine.txt");
    std::fs::remove_dir_all(&kept).unwrap();
    std::fs::write(&kept, "").unwrap();
    assert!(store.remove("fake").unwrap_err().contains("is in the way and cannot be moved to"));
    assert!(store.kit("fake").is_some() && folder.join("0.1.0/mine.txt").is_file());
}

/// A kit's folder that is a link to one of a person's: nothing in that one moves or goes, whether the kit is
/// removed, or a version is put in the place of what is no version.
#[cfg(unix)]
#[test]
fn what_a_linked_kit_folder_leads_to_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let kit = |version: &str| support::kit_folder(dir.path(), version, &manifest("fake", version, P, "kfake", "kition-fake"), b"a program");
    store.add(&kit("0.2.0")).unwrap();
    store.add(&kit("0.3.0")).unwrap();
    let (folder, elsewhere) = (home.kits().join("fake"), dir.path().join("elsewhere"));
    std::fs::rename(&folder, &elsewhere).unwrap();
    std::fs::create_dir_all(elsewhere.join("0.1.0")).unwrap();
    std::fs::write(elsewhere.join("0.1.0/notes.txt"), "mine").unwrap();
    std::fs::create_dir_all(elsewhere.join("0.0.1")).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &folder).unwrap();
    let as_it_was = || {
        assert_eq!(contents(&elsewhere), ["0.0.1", "0.1.0", "0.2.0", "0.3.0"]);
        assert_eq!(std::fs::read_to_string(elsewhere.join("0.1.0/notes.txt")).unwrap(), "mine");
        assert!(folder.is_symlink() && !home.root().join("kept").exists() && contents(&home.tmp()).is_empty());
    };

    let refused = store.remove("fake").unwrap_err();
    assert!(refused.contains("is a link") && refused.contains("remove the link"), "{refused}");
    as_it_was();
    let refused = store.add(&kit("0.1.0")).unwrap_err();
    assert!(refused.contains("is a link"), "{refused}");
    as_it_was();
    // The older versions stay there too.
    assert!(store.hold("fake", &mut || {}).unwrap_err().contains("is a link"));
    assert!(store.prune("fake").is_empty());
    as_it_was();
}

/// The same when a version is installed that is not there, when one that is there is pinned, and when an editor
/// is put beside it: a kit is held before it changes, and one whose folder is a link is not.
#[cfg(unix)]
#[test]
fn nothing_is_installed_or_pinned_through_a_linked_kit_folder() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let archive = |version: &str| kit_archive("fake", version, P, "kfake", "kition-fake", b"one");
    IndexBuilder::new()
        .kit(&served, "fake", "kfake", &[("0.1.0", P, archive("0.1.0")), ("0.2.0", P, archive("0.2.0"))])
        .editor(&served, "fake", "0.1.0", &support::editor_archive("fake", "0.1.0"), None)
        .write(&served);
    let server = Server::start(&served);
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let loaded = load(&home, server.url("kits-index.json"), &server);
    let (there, missing) = (Version::new(0, 1, 0), Version::new(0, 2, 0));
    store.install(&loaded, "fake", Some(&there)).unwrap();
    let (folder, elsewhere) = (home.kits().join("fake"), dir.path().join("elsewhere"));
    std::fs::rename(&folder, &elsewhere).unwrap();
    std::fs::write(elsewhere.join("pinned"), "9.9.9\n").unwrap();
    std::os::unix::fs::symlink(&elsewhere, &folder).unwrap();
    let editors = Editors::new(store.clone());
    let as_it_was = |refused: String| {
        assert!(refused.contains("is a link") && refused.contains("remove the link"), "{refused}");
        assert_eq!(contents(&elsewhere), ["0.1.0", "pinned"]);
        assert_eq!(std::fs::read_to_string(elsewhere.join("pinned")).unwrap(), "9.9.9\n");
    };
    as_it_was(store.install(&loaded, "fake", Some(&missing)).unwrap_err());
    as_it_was(store.install(&loaded, "fake", Some(&there)).unwrap_err());
    as_it_was(store.pin("fake", Some(&there)).unwrap_err());
    as_it_was(store.pin("fake", None).unwrap_err());
    as_it_was(editors.install(&loaded, "fake", &there, &mut |_, _| {}).unwrap_err());

    // Only the folder of the editors is one: the program is installed, and no editor there.
    std::fs::remove_file(&folder).unwrap();
    std::fs::rename(&elsewhere, &folder).unwrap();
    std::fs::create_dir(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, folder.join("ui")).unwrap();
    assert_eq!(store.install(&loaded, "fake", Some(&missing)).unwrap().1, Outcome::Installed(missing));
    let refused = editors.install(&loaded, "fake", &there, &mut |_, _| {}).unwrap_err();
    assert!(refused.contains("is a link") && contents(&elsewhere).is_empty(), "{refused}");
}

/// The folder that kition works in is asked for in one way, so a link in its place is refused also when only
/// the editor is missing, and nothing there is cleared.
#[cfg(unix)]
#[test]
fn an_editor_is_not_unpacked_in_a_linked_temporary_folder() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    IndexBuilder::new()
        .kit(&served, "fake", "kfake", &[("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"one"))])
        .editor(&served, "fake", "0.1.0", &support::editor_archive("fake", "0.1.0"), None)
        .write(&served);
    let server = Server::start(&served);
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let loaded = load(&home, server.url("kits-index.json"), &server);
    store.install(&loaded, "fake", None).unwrap();

    let shared = dir.path().join("shared");
    let left = shared.join("add-77-0123456789abcdef");
    std::fs::create_dir_all(&left).unwrap();
    two_days_old(&left);
    std::fs::remove_dir_all(home.tmp()).unwrap();
    std::os::unix::fs::symlink(&shared, home.tmp()).unwrap();
    let version = Version::new(0, 1, 0);
    assert_eq!(store.install(&loaded, "fake", None).unwrap().1, Outcome::Present(version.clone()));
    let editors = Editors::new(store);
    let refused = editors.install(&loaded, "fake", &version, &mut |_, _| {}).unwrap_err();
    assert!(refused.contains("is a link") && refused.contains("remove the link"), "{refused}");
    assert!(editors.installed("fake").is_empty() && left.is_dir());

    std::fs::remove_file(home.tmp()).unwrap();
    assert_eq!(editors.install(&loaded, "fake", &version, &mut |_, _| {}).unwrap(), Outcome::Installed(version));
}

/// The file by which kition knows a folder of `tmp/` that it, or an installer, worked in.
const MARK: &str = ".kition-work";

/// Says that `path`, a file or a folder, was last changed two days ago.
fn two_days_old(path: &Path) {
    let mut options = std::fs::OpenOptions::new();
    #[cfg(not(windows))]
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES, and FILE_FLAG_BACKUP_SEMANTICS, without which a folder is not opened.
        options.access_mode(0x100).custom_flags(0x0200_0000);
    }
    options.open(path).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 3600)).unwrap();
}

/// A home whose `tmp/` is a person's (`KITION_HOME` names a folder that was there): only what a kition that
/// was stopped left goes, and never what a link leads to. An install that fails clears no more.
#[test]
fn only_kitions_own_old_work_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let kit = support::kit_folder(dir.path(), "carried", &manifest("fake", "0.1.0", P, "kfake", "kition-fake"), b"a program");
    let (left, going_on) = ("install-fake-0.1.0-77-0123456789abcdef", "add-78-0123456789abcdef");
    let mine = ["photos", "install.backup", "add"];
    for folder in mine.iter().chain([&left, &going_on]) {
        std::fs::create_dir_all(home.tmp().join(folder)).unwrap();
        std::fs::write(home.tmp().join(folder).join("notes.txt"), *folder).unwrap();
    }
    std::fs::write(home.tmp().join(left).join(MARK), "").unwrap();
    std::fs::write(home.tmp().join("letter.txt"), "mine").unwrap();
    for old in mine.iter().chain([&left, &"letter.txt"]) {
        two_days_old(&home.tmp().join(old));
    }

    assert!(store.add(&dir.path().join("nowhere")).unwrap_err().contains("no such file or folder"));
    assert_eq!(contents(&home.tmp()), ["add", going_on, "install.backup", "letter.txt", "photos"]);
    store.add(&kit).unwrap();
    assert_eq!(contents(&home.tmp()), ["add", going_on, "install.backup", "letter.txt", "photos"]);
    assert_eq!(std::fs::read_to_string(home.tmp().join("photos/notes.txt")).unwrap(), "photos");

    // What an installer left is a folder with its mark in it, and one without is a person's, however it is named.
    let (by_shell, by_powershell) = (home.tmp().join("install-kition.a1B2c3"), home.tmp().join("install-kition.0a1b2c3d"));
    let (file, folder) = (home.tmp().join("install-kition.backup"), home.tmp().join("install-kition.archive"));
    let named = ["install-kition.copies", "install-kition.0a1b2c3e", "install-fake-0.1.0-77-0123456789abcdee"].map(|name| home.tmp().join(name));
    for made in [&by_shell, &by_powershell, &folder].into_iter().chain(&named) {
        std::fs::create_dir_all(made.join("inner")).unwrap();
    }
    for marked in [&by_shell, &by_powershell] {
        std::fs::write(marked.join(MARK), "").unwrap();
    }
    std::fs::write(&file, "mine").unwrap();
    for old in [&by_shell, &by_powershell, &folder, &file].into_iter().chain(&named) {
        two_days_old(old);
    }
    store.add(&kit).unwrap();
    assert!(!by_shell.exists() && !by_powershell.exists() && file.is_file() && folder.is_dir());
    assert!(named.iter().all(|folder| folder.join("inner").is_dir()));

    // A link to another folder is not worked in, and nothing there goes.
    #[cfg(unix)]
    {
        store.remove("fake").unwrap();
        let shared = dir.path().join("shared");
        std::fs::rename(home.tmp(), &shared).unwrap();
        std::fs::create_dir(shared.join(left)).unwrap();
        std::fs::write(shared.join(left).join(MARK), "").unwrap();
        two_days_old(&shared.join(left));
        std::os::unix::fs::symlink(&shared, home.tmp()).unwrap();
        let error = store.add(&kit).unwrap_err();
        assert!(error.contains("is a link") && error.contains("remove the link"), "{error}");
        assert!(shared.join(left).is_dir() && store.kit("fake").is_none());
    }
}

/// Another program (Kition's desktop app) adds a kit by renaming a complete folder into
/// `kits/<kit>/<version>/`; an incomplete one is not a kit.
#[test]
fn sees_a_kit_another_program_put_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    let store = Store::new(home.clone());
    let staged = dir.path().join("staged");
    std::fs::create_dir_all(&staged).unwrap();
    std::fs::write(staged.join("kit.json"), manifest("desk", "1.2.0", P, "kdesk", "kition-desk").to_string()).unwrap();
    std::fs::create_dir_all(home.kits().join("desk")).unwrap();
    std::fs::create_dir_all(home.kits().join("desk").join("1.3.0")).unwrap();
    assert!(store.kit("desk").is_none(), "a folder without its kit.json and executable is no kit");
    std::fs::write(staged.join(format!("kition-desk{}", std::env::consts::EXE_SUFFIX)), b"x").unwrap();
    std::fs::rename(&staged, home.kits().join("desk").join("1.2.0")).unwrap();
    let listed = store.list();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].in_use().unwrap().version, Version::new(1, 2, 0));
}
