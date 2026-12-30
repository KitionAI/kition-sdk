//! `kits/host.json` (`kition_cli::host_pins`), which Kition Desktop leaves in the Kition home: `kition mcp`
//! installs a kit that is not there at the version the app wants, without the kit index when it
//! cannot be read, `kition kit` lists, installs and keeps the kits at that version, and a file that
//! does not count changes nothing.

mod support;

use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kition_cli::home::{Home, platform};
use kition_cli::host_pins::HostPins;
use kition_cli::store::{Kept, Store};
use semver::Version;
use serde_json::{Value, json};
use support::{IndexBuilder, Server, integrity, kit_archive, kition, run};

const P: &str = "kition-kit/1";

/// The file as Kition Desktop writes it, for this machine, the app being `executable`. Kition's own tests
/// hold what it writes to a copy of this one.
fn sample(executable: &Path) -> Value {
    let mut file: Value = serde_json::from_str(&include_str!("fixtures/host-pins/host.json").replace("{platform}", &platform())).unwrap();
    file["executable"] = json!(executable);
    file
}

fn write(home: &Path, text: &str) {
    std::fs::create_dir_all(home.join("kits")).unwrap();
    std::fs::write(home.join("kits/host.json"), text).unwrap();
}

#[test]
fn the_apps_file_is_read_while_the_app_is_there() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("Kition");
    let read = |file: &Value| {
        write(dir.path(), &file.to_string());
        HostPins::read(&Home::at(dir.path()))
    };
    assert_eq!(HostPins::read(&Home::at(dir.path())), None, "no file");
    assert_eq!(read(&sample(&app)), None, "the app is gone");
    std::fs::write(&app, "").unwrap();
    let pins = read(&sample(&app)).unwrap();
    assert_eq!((pins.host.as_str(), pins.version.as_str(), &pins.executable), ("Kition Desktop", "0.2.2026122611", &app));
    let (name, sheet) = pins.index.for_extension("csv").unwrap();
    assert_eq!((name, sheet.id.as_str(), sheet.name.as_str(), &sheet.views), ("sheet", "kit.sheet", "Sheet", &vec!["ods".to_owned()]));
    assert_eq!(sheet.versions["0.2.2026122601"].platforms[&platform()].size, 9_123_456);
    assert!(Store::new(Home::at(dir.path())).list().is_empty(), "the file is no kit");

    for (pointer, value) in [
        ("/format", json!(2)),
        ("/kits/sheet/program/package", json!("left-pad")),
        ("/kits/sheet/program/integrity", json!("sha1-abc")),
        ("/kits/sheet/version", json!("latest")),
        ("/kits", json!([])),
    ] {
        let mut file = sample(&app);
        *file.pointer_mut(pointer).unwrap() = value;
        assert_eq!(read(&file), None, "{pointer}");
    }
    write(dir.path(), "{ \"format\": 1");
    assert_eq!(HostPins::read(&Home::at(dir.path())), None, "half a file");
    assert_eq!(read(&sample(dir.path())), None, "a folder is no program");
    let mut newer = sample(&app);
    newer["kits"]["sheet"]["since"] = json!("2026");
    assert!(read(&newer).is_some(), "a field this kition does not know");
}

/// The kit `fake` in versions 0.1.0 and 0.2.0, in a registry and an index of its own, a home, and an app that
/// wants 0.1.0.
struct Scene {
    server: Server,
    index: String,
    home: PathBuf,
    workspace: PathBuf,
    pins: Value,
    /// What the last tool call answered.
    answer: Mutex<Value>,
    _dir: tempfile::TempDir,
}

impl Scene {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let folder = |name: &str| {
            let folder = dir.path().join(name);
            std::fs::create_dir_all(&folder).unwrap();
            folder
        };
        let (served, workspace, home) = (folder("served"), folder("workspace"), folder("home"));
        std::fs::write(workspace.join("a.kfake"), "a file").unwrap();
        let program = |version: &str| kit_archive("fake", version, P, "kfake", "kition-fake", b"no program");
        let index =
            IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", P, program("0.1.0")), ("0.2.0", P, program("0.2.0"))]).write(&served);
        let app = dir.path().join("Kition");
        std::fs::write(&app, "").unwrap();
        let wanted = program("0.1.0");
        let package = json!({ "package": format!("@kition/fake-{}", platform()), "size": wanted.len(), "integrity": integrity(&wanted) });
        let kit = json!({ "name": "Fake", "version": "0.1.0", "protocol": P, "extensions": ["kfake"], "views": [], "program": package });
        let pins = json!({ "format": 1, "host": "Kition Desktop", "version": "1.0.0", "executable": app, "kits": { "fake": kit } });
        let (index, answer) = (index.display().to_string(), Mutex::default());
        Self { server: Server::start(&served), index, home, workspace, pins, answer, _dir: dir }
    }

    /// `kition mcp` that serves in its own process.
    fn mcp(&self) -> Command {
        let mut command = kition(&self.home);
        command.args(["mcp", "--no-relay"]).env("KITION_INDEX", &self.index);
        command
    }

    /// The file that the programs using `version` hold.
    fn used(&self, version: &str) -> File {
        std::fs::create_dir_all(self.home.join("locks")).unwrap();
        File::options().read(true).write(true).create(true).truncate(false).open(self.home.join(format!("locks/fake-{version}.use"))).unwrap()
    }

    /// An agent names the file of the kit, once `started` has seen what `kition mcp` says of itself; the
    /// versions installed after that. The kit is no program, so the call itself fails.
    fn named(&self, index: &str, started: impl FnOnce(&Value)) -> Vec<String> {
        self.served(kition(&self.home).arg("mcp").env("KITION_INDEX", index), started)
    }

    /// [`Scene::named`] with the `kition mcp` that `command` starts.
    fn served(&self, command: &mut Command, started: impl FnOnce(&Value)) -> Vec<String> {
        command.arg("--workspace").arg(&self.workspace).env("KITION_NPM_REGISTRY", self.server.url(""));
        let mut child = support::start(command.stdin(Stdio::piped()).stdout(Stdio::piped()));
        let mut stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut ask = |id: u64, method: &str, params: Value| {
            writeln!(stdin, "{}", json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })).unwrap();
            loop {
                let message: Value = serde_json::from_str(&lines.next().expect("an answer").unwrap()).unwrap();
                if message["id"] == json!(id) {
                    return message["result"].clone();
                }
            }
        };
        let client = json!({ "name": "test", "version": "1" });
        started(&ask(1, "initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": client })));
        *self.answer.lock().unwrap() = ask(2, "tools/call", json!({ "name": "kit_inspect", "arguments": { "path": "a.kfake" } }));
        drop(stdin);
        child.wait().unwrap();
        self.installed()
    }

    fn installed(&self) -> Vec<String> {
        let kit = Store::new(Home::at(&self.home)).kit("fake");
        kit.into_iter().flat_map(|kit| kit.versions).map(|installed| installed.version.to_string()).collect()
    }

    /// The scene's index as `change` leaves it, in a file of its own.
    fn index_with(&self, change: impl FnOnce(&mut Value)) -> String {
        let mut index: Value = serde_json::from_str(&std::fs::read_to_string(&self.index).unwrap()).unwrap();
        change(&mut index["kits"]["fake"]);
        let file = self.home.with_file_name("other-index.json");
        std::fs::write(&file, index.to_string()).unwrap();
        file.display().to_string()
    }

    /// Puts `version` in the store as another program does, with one rename.
    fn put(&self, version: &str) {
        self.put_program(version, b"no program");
    }

    fn put_program(&self, version: &str, program: &[u8]) {
        support::kit_folder(&self.home, "staged", &support::manifest("fake", version, P, "kfake", "kition-fake"), program);
        std::fs::create_dir_all(self.home.join("kits/fake")).unwrap();
        std::fs::rename(self.home.join("staged"), self.home.join("kits/fake").join(version)).unwrap();
    }
}

#[test]
fn a_kit_that_is_not_there_is_installed_at_the_version_the_app_wants() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    assert_eq!(scene.named(&scene.index, |_| {}), ["0.1.0"], "not the index's newest");
}

#[test]
fn an_index_that_cannot_be_read_does_not_keep_the_apps_kit_away() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    let missing = scene.home.join("no-index.json").display().to_string();
    let offers = |started: &Value| {
        let instructions = started["instructions"].as_str().unwrap();
        assert!(instructions.contains("Kits installed when you first use a file of theirs") && instructions.contains("Fake ("), "{instructions}");
    };
    assert_eq!(scene.named(&missing, offers), ["0.1.0"]);
    std::fs::remove_dir_all(scene.home.join("kits")).unwrap();
    assert!(scene.named(&missing, |_| {}).is_empty(), "without the app's file there is nothing to install from");
}

/// The kit index knows better than a file the app wrote when it started: the package of the version
/// the app wants is the index's, and the app's own stands in where the index has none.
#[test]
fn the_index_has_the_package_and_the_app_the_version() {
    let mut scene = Scene::new();
    let sound = scene.pins["kits"]["fake"]["program"]["integrity"].take();
    let program = &mut scene.pins["kits"]["fake"]["program"];
    program["integrity"] = json!(integrity(b"a package that was replaced"));
    write(&scene.home, &scene.pins.to_string());
    assert_eq!(scene.named(&scene.index, |_| {}), ["0.1.0"], "installed from the index's package");

    // An index that reads and has not that version: the app's package, here a sound one again.
    let without = scene.index_with(|kit| drop(kit["versions"].as_object_mut().unwrap().remove("0.1.0")));
    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    assert!(scene.named(&without, |_| {}).is_empty(), "the app's package is not the one the registry has");
    scene.pins["kits"]["fake"]["program"]["integrity"] = sound;
    write(&scene.home, &scene.pins.to_string());
    assert_eq!(scene.named(&without, |_| {}), ["0.1.0"], "installed from the app's package");

    // A kind of file the index has learned since the app was made is still the app's kit.
    scene.pins["kits"]["fake"]["extensions"] = json!(["kother"]);
    write(&scene.home, &scene.pins.to_string());
    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    assert_eq!(scene.named(&scene.index, |_| {}), ["0.1.0"], "not the index's newest");
}

/// A person who names the index to install from gets what it lists.
#[test]
fn an_index_named_on_the_command_line_decides() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    assert_eq!(scene.served(kition(&scene.home).args(["mcp", "--index", &scene.index]), |_| {}), ["0.2.0"]);
}

#[test]
fn a_file_that_does_not_count_leaves_the_newest_version() {
    let scene = Scene::new();
    let changed = |pointer: &str, value: Value| {
        let mut pins = scene.pins.clone();
        *pins.pointer_mut(pointer).unwrap() = value;
        pins.to_string()
    };
    for (what, text) in [
        ("no file", None),
        ("damaged", Some("{ \"format\": 1".to_owned())),
        ("another format", Some(changed("/format", json!(2)))),
        ("the app is gone", Some(changed("/executable", json!(scene.home.join("gone"))))),
        ("a kit this kition cannot run", Some(changed("/kits/fake/protocol", json!("kition-kit/99")))),
        ("other kits only", Some(changed("/kits", json!({})))),
    ] {
        let _ = std::fs::remove_dir_all(scene.home.join("kits"));
        if let Some(text) = text {
            write(&scene.home, &text);
        }
        assert_eq!(scene.named(&scene.index, |_| {}), ["0.2.0"], "{what}");
    }
}

#[test]
fn a_version_that_is_there_is_used_and_no_other_comes() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    scene.put("0.0.9");
    assert_eq!(scene.named(&scene.index, |_| {}), ["0.0.9"]);
    // The app's download, or another program's, while the server runs.
    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    assert_eq!(scene.named(&scene.index, |_| scene.put("0.0.9")), ["0.0.9"]);
    assert!(scene.server.seen.lock().unwrap().is_empty(), "nothing was downloaded: {:?}", scene.server.seen.lock().unwrap());
}

/// The program that starts is the one of the version in use: the older one a person pinned, and one
/// that came while the server ran.
#[cfg(unix)]
#[test]
fn the_program_of_the_version_in_use_is_started() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    let started = scene.workspace.join("started");
    let program = format!("#!/bin/sh\nprintf '%s\\n' \"$0\" >> '{}'\nexit 3\n", started.display());
    let put = |version: &str| scene.put_program(version, program.as_bytes());
    let ran = || {
        let names = std::fs::read_to_string(&started).unwrap_or_default();
        let _ = std::fs::remove_file(&started);
        let versions = names.lines().map(|name| Path::new(name).parent().unwrap().file_name().unwrap().to_string_lossy().into_owned());
        versions.collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>()
    };
    put("0.0.9");
    put("0.2.0");
    Store::new(Home::at(&scene.home)).pin("fake", Some(&Version::new(0, 0, 9))).unwrap();
    // Without --unified, kit_inspect is there only for kits that are not installed.
    scene.served(kition(&scene.home).args(["mcp", "--unified"]).env("KITION_INDEX", &scene.index), |_| {});
    assert_eq!(ran(), ["0.0.9"], "the pinned one");

    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    scene.named(&scene.index, |_| put("0.0.9"));
    assert_eq!(ran(), ["0.0.9"], "the one that came");
}

/// What a running `kition mcp` serves stays while it runs, whatever other programs do to the kit.
#[test]
fn a_version_a_program_uses_stays_until_it_ends() {
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    scene.put("0.1.0");
    let versions = scene.served(&mut scene.mcp(), |_| {
        let refused = store.remove("fake").unwrap_err();
        assert!(refused.contains("fake 0.1.0 is in use") && refused.contains("try again"), "{refused}");
        // An upgrade puts the next version beside it.
        scene.put("0.2.0");
        assert!(store.prune("fake").is_empty());
        let (ok, _, err) = run(kition(&scene.home).args(["kit", "remove", "fake"]));
        assert!(!ok && err.contains("is in use"), "{err}");
    });
    assert_eq!(versions, ["0.2.0", "0.1.0"]);
    assert_eq!(store.prune("fake"), [Version::new(0, 1, 0)]);
    assert_eq!(store.remove("fake").unwrap(), [Version::new(0, 2, 0)]);
    assert!(!scene.home.join("kits/fake").exists());
}

/// A server that starts while another program deletes the version in use takes the one that came, and
/// keeps that.
#[test]
fn a_version_that_is_being_deleted_is_not_used() {
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    scene.put("0.1.0");
    let alone = scene.used("0.1.0");
    alone.try_lock().unwrap();
    let versions = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(500));
            scene.put("0.2.0");
            std::fs::remove_dir_all(scene.home.join("kits/fake/0.1.0")).unwrap();
            drop(alone);
        });
        scene.served(&mut scene.mcp(), |_| {
            let refused = store.remove("fake").unwrap_err();
            assert!(refused.contains("fake 0.2.0 is in use"), "{refused}");
        })
    });
    assert_eq!(versions, ["0.2.0"]);
    assert_eq!(store.remove("fake").unwrap(), [Version::new(0, 2, 0)]);
}

/// The other program is not done in time: the version is still there and may go at any moment, so a server
/// says so instead of using it, and ends as every other.
#[test]
fn a_version_that_stays_in_deletion_is_an_error() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    let store = Store::new(Home::at(&scene.home));
    scene.put("0.1.0");
    let alone = scene.used("0.1.0");
    alone.try_lock().unwrap();
    let installed = store.kit("fake").unwrap().in_use().unwrap().clone();
    let refused = store.keep(&installed).unwrap_err();
    assert!(refused.contains("fake 0.1.0 is being deleted by another program"), "{refused}");
    let start = Instant::now();
    scene.served(&mut scene.mcp(), |_| {});
    assert!(start.elapsed() < Duration::from_secs(40), "it asked again and again");
    let answer = scene.answer.lock().unwrap().to_string();
    assert!(answer.contains("is being deleted by another program"), "{answer}");
    drop(alone);
    assert_eq!(store.keep(&installed), Ok(Kept::Held));
}

/// Two programs use a version, and one of them finds it damaged: the other's use still counts, for a
/// clean-up and for an install that would replace the damaged one.
#[test]
fn a_program_that_leaves_a_version_leaves_it_to_the_others() {
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    scene.put("0.1.0");
    let installed = store.kit("fake").unwrap().in_use().unwrap().clone();
    let (manifest, aside) = (installed.folder.join("kit.json"), installed.folder.join("aside.json"));
    let again = support::kit_folder(&scene.workspace, "again", &support::manifest("fake", "0.1.0", P, "kfake", "kition-fake"), b"no program");
    scene.served(&mut scene.mcp(), |_| {
        std::fs::rename(&manifest, &aside).unwrap();
        assert_eq!(store.keep(&installed), Ok(Kept::Gone));
        let refused = store.add(&again).unwrap_err();
        assert!(refused.contains("fake 0.1.0 is in use"), "{refused}");
        std::fs::rename(&aside, &manifest).unwrap();
        scene.put("0.2.0");
        assert!(store.prune("fake").is_empty(), "the server uses it");
    });
    let _alone = support::no_program_starts();
    // Nobody uses it: a damaged one is replaced.
    std::fs::remove_file(&manifest).unwrap();
    store.add(&again).unwrap();
    assert!(manifest.is_file());
    assert_eq!(store.prune("fake"), [Version::new(0, 1, 0)]);
}

/// A clean-up that cannot move a version aside leaves its file to the program that waits for it.
#[test]
fn a_clean_up_that_fails_takes_no_version_from_another() {
    let _alone = support::no_program_starts();
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    scene.put("0.1.0");
    scene.put("0.2.0");
    let waits = scene.used("0.1.0");
    let _ = std::fs::remove_dir_all(scene.home.join("tmp"));
    std::fs::write(scene.home.join("tmp"), "no folder").unwrap();
    assert!(store.prune("fake").is_empty());
    waits.try_lock_shared().unwrap();
    std::fs::remove_file(scene.home.join("tmp")).unwrap();
    assert!(store.prune("fake").is_empty(), "it is used");
    drop(waits);
    assert_eq!(store.prune("fake"), [Version::new(0, 1, 0)]);
    assert!(scene.home.join("locks/fake-0.1.0.use").is_file(), "for the next program that asks");
}

/// Where no file can be held, nothing is deleted or replaced but at a person's word, and that says so.
#[cfg(unix)]
#[test]
fn without_locks_only_a_person_removes() {
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    std::fs::create_dir_all(scene.home.join("locks")).unwrap();
    for version in ["0.1.0", "0.2.0", "0.3.0"] {
        std::os::unix::fs::symlink(scene.home.join("nowhere/file"), scene.home.join(format!("locks/fake-{version}.use"))).unwrap();
    }
    scene.put("0.1.0");
    scene.put("0.2.0");
    let installed = store.kit("fake").unwrap().in_use().unwrap().clone();
    assert!(matches!(store.keep(&installed), Ok(Kept::NotPossible(_))));
    assert!(store.prune("fake").is_empty());
    let damaged = scene.home.join("kits/fake/0.3.0");
    std::fs::create_dir_all(&damaged).unwrap();
    let again = support::kit_folder(&scene.workspace, "again", &support::manifest("fake", "0.3.0", P, "kfake", "kition-fake"), b"no program");
    let refused = store.add(&again).unwrap_err();
    assert!(refused.contains("cannot be told") && refused.contains("move that folder elsewhere"), "{refused}");
    assert!(damaged.is_dir());
    let (ok, out, err) = run(kition(&scene.home).args(["kit", "remove", "fake"]));
    assert!(ok && err.contains("whether a program uses fake 0.2.0 cannot be told"), "{out}{err}");
    assert!(!scene.home.join("kits/fake").exists());
}

/// An upgrade by another program leaves the version the app wants while the app is there.
#[test]
fn the_version_the_app_wants_is_not_cleaned_up() {
    let scene = Scene::new();
    let store = Store::new(Home::at(&scene.home));
    write(&scene.home, &scene.pins.to_string());
    for version in ["0.0.9", "0.1.0", "0.2.0"] {
        scene.put(version);
    }
    assert_eq!(store.prune("fake"), [Version::new(0, 0, 9)]);
    assert_eq!(scene.installed(), ["0.2.0", "0.1.0"]);
    std::fs::remove_file(scene.pins["executable"].as_str().unwrap()).unwrap();
    assert_eq!(store.prune("fake"), [Version::new(0, 1, 0)], "the app is gone");
    let left: Vec<_> = std::fs::read_dir(scene.home.join("kits/fake")).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    assert_eq!(left, ["0.2.0"]);
}

/// The kits of the app are listed though none is there and the index has none of them.
#[test]
fn the_kits_of_the_app_are_listed() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("Kition");
    std::fs::write(&app, "").unwrap();
    let home = dir.path().join("home");
    write(&home, &sample(&app).to_string());
    let index = IndexBuilder::new().write(dir.path());
    let list = |index: &Path, args: &[&str]| run(kition(&home).args(["kit", "list"]).args(args).env("KITION_INDEX", index));
    let expected: Value = serde_json::from_str(include_str!("fixtures/host-pins/kit-list.json")).unwrap();
    for index in [&index, &dir.path().join("no-index.json")] {
        let (ok, out, err) = list(index, &["--json"]);
        assert!(ok, "{err}");
        let listed: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(json!({ "host": listed["host"], "kits": listed["kits"] }), expected, "{}", index.display());
    }
    let (ok, out, err) = list(&index, &[]);
    assert!(ok && out.contains("Sheet") && out.contains("available"), "{out}{err}");
    assert!(err.contains("at the version Kition Desktop uses") && !err.contains("not listed here"), "{err}");
}

/// The app has the editors of its kits inside it: the list does not call one missing that a person has.
#[test]
fn the_editor_of_a_kit_of_the_app_is_in_the_app() {
    let scene = Scene::new();
    let editor = || {
        let (ok, out, err) = run(kition(&scene.home).args(["kit", "list"]).env("KITION_INDEX", &scene.index));
        assert!(ok, "{err}");
        let row = out.lines().find(|line| line.starts_with("fake")).unwrap();
        row.split("  ").map(str::trim).filter(|cell| !cell.is_empty()).nth(3).unwrap().to_owned()
    };
    assert_eq!(editor(), "-", "without the app");
    write(&scene.home, &scene.pins.to_string());
    assert_eq!(editor(), "in Kition Desktop");
    scene.put("0.1.0");
    assert_eq!(editor(), "in Kition Desktop", "also when the program is downloaded");
    scene.put("0.2.0");
    std::fs::write(scene.home.join("kits/fake/pinned"), "0.2.0\n").unwrap();
    assert_eq!(editor(), "none", "the app has the editor of 0.1.0 alone");
}

/// `kition kit` and the app have one version of a kit, and a version a person gives stays the
/// person's.
#[test]
fn the_kits_of_the_app_are_installed_and_kept_at_its_version() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    let missing = scene.home.join("no-index.json").display().to_string();
    let kit = |index: &str, args: &[&str]| {
        let command = &mut kition(&scene.home);
        let (ok, out, err) = run(command.arg("kit").args(args).env("KITION_INDEX", index).env("KITION_NPM_REGISTRY", scene.server.url("")));
        assert!(ok, "{args:?}: {out}{err}");
        (out, err)
    };
    let row = || {
        let listed: Value = serde_json::from_str(&kit(&scene.index, &["list", "--json"]).0).unwrap();
        let row = &listed["kits"][0];
        json!([row["state"], row["inUse"], row["pinned"], row["wanted"], row["upgrade"]])
    };
    assert_eq!(row(), json!(["available", null, null, "0.1.0", false]));
    kit(&scene.index, &["install", "fake"]);
    assert_eq!(row(), json!(["downloaded", "0.1.0", null, "0.1.0", false]), "not the index's newest");
    for args in [&["upgrade"][..], &["upgrade", "kit.fake"]] {
        let (out, _) = kit(&missing, args);
        assert!(out.contains("fake stays at 0.1.0: Kition Desktop uses it"), "{out}");
    }
    assert_eq!(scene.installed(), ["0.1.0"]);

    // A version the person gives.
    kit(&scene.index, &["install", "fake@0.2.0"]);
    assert_eq!(row(), json!(["downloaded", "0.2.0", "0.2.0", "0.1.0", false]));
    let (out, _) = kit(&scene.index, &["list"]);
    assert!(out.contains("downloaded 0.2.0 (pinned by you; Kition Desktop wants 0.1.0)"), "{out}");
    let served = |args: &[&str]| run(kition(&scene.home).args(["mcp", "--no-relay", "--workspace"]).arg(&scene.workspace).args(args)).2;
    let said = served(&[]);
    assert_eq!(said.matches("fake is at 0.2.0, the version you chose; Kition Desktop wants 0.1.0").count(), 1, "{said}");
    assert!(!served(&["--index", &scene.index]).contains("the version you chose"));

    // Back to the app's, without the index.
    kit(&missing, &["remove", "fake"]);
    let (out, err) = kit(&missing, &["install", "fake"]);
    assert!(out.contains("installed fake 0.1.0") && err.contains("installing what Kition Desktop uses"), "{out}{err}");
    assert_eq!(row(), json!(["downloaded", "0.1.0", null, "0.1.0", false]));

    // An older one there: the app's, and the pin goes.
    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    scene.put("0.0.9");
    Store::new(Home::at(&scene.home)).pin("fake", Some(&Version::new(0, 0, 9))).unwrap();
    let (out, _) = kit(&scene.index, &["upgrade", "fake"]);
    assert!(out.contains("fake stays at 0.0.9 (pinned)") && out.contains("`kition kit install fake`"), "{out}");
    kit(&scene.index, &["install", "fake"]);
    assert_eq!(row(), json!(["downloaded", "0.1.0", null, "0.1.0", false]));

    // An index the person names decides.
    let (out, _) = kit(&missing, &["upgrade", "--index", &scene.index]);
    assert!(out.contains("upgraded fake 0.1.0 -> 0.2.0"), "{out}");
    assert_eq!(scene.installed(), ["0.2.0", "0.1.0"], "the app's stays");
}

/// Whichever versions are there, the command that `kition` names for the app's version puts it in use, also
/// when the index does not have that version or cannot be read.
#[test]
fn the_command_named_for_the_apps_version_puts_it_in_use() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    let missing = scene.home.join("no-index.json").display().to_string();
    let without = scene.index_with(|kit| drop(kit["versions"].as_object_mut().unwrap().remove("0.1.0")));
    let kition =
        |index: &str, args: &[&str]| run(kition(&scene.home).args(args).env("KITION_INDEX", index).env("KITION_NPM_REGISTRY", scene.server.url("")));
    let workspace = scene.workspace.display().to_string();
    // One older than the app's, and one newer, which only the version named goes before.
    let (older, both) = (vec!["0.0.9"], vec!["0.0.9", "0.2.0"]);
    let (follows, named) = ("kition kit install fake", "kition kit install fake@0.1.0");
    for (index, there, pinned, command) in [
        (&missing, &older, "0.0.9", follows),
        (&missing, &both, "0.0.9", named),
        (&without, &both, "0.0.9", named),
        (&missing, &both, "0.2.0", named),
    ] {
        let _ = std::fs::remove_dir_all(scene.home.join("kits/fake"));
        for version in there {
            scene.put(version);
        }
        Store::new(Home::at(&scene.home)).pin("fake", Some(&Version::parse(pinned).unwrap())).unwrap();
        let (_, _, said) = kition(index, &["mcp", "--no-relay", "--workspace", &workspace]);
        assert!(said.contains(&format!("fake is at {pinned}, the version you chose; Kition Desktop wants 0.1.0 (`{command}`)")), "{said}");
        let (_, out, _) = kition(index, &["doctor"]);
        assert!(out.contains(&format!("fix: {command}\n")), "{out}");
        let (_, out, _) = kition(index, &["kit", "upgrade", "fake"]);
        assert!(out.contains(&format!("fake stays at {pinned} (pinned): Kition Desktop wants 0.1.0, which `{command}` installs")), "{out}");
        let (ok, out, err) = kition(index, &command.split(' ').skip(1).collect::<Vec<_>>());
        assert!(ok, "{out}{err}");
        // The one named stays when the app comes with another, which is said.
        let stays = "fake stays at 0.1.0 also when Kition Desktop wants another, until `kition kit install fake`";
        assert_eq!(out.contains(stays), command == named, "{out}");
        assert_eq!(Store::new(Home::at(&scene.home)).kit("fake").unwrap().in_use().unwrap().version, Version::new(0, 1, 0), "{out}");
    }
    // Pinned to the version the app wants.
    let (_, out, _) = kition(&missing, &["kit", "list"]);
    assert!(out.contains("downloaded 0.1.0 (pinned by you) "), "{out}");
    let (_, out, _) = kition(&missing, &["kit", "upgrade", "fake"]);
    let said = "fake stays at 0.1.0 (pinned): Kition Desktop uses it. Update Kition Desktop to upgrade it, then run `kition kit install fake`\n";
    assert_eq!(out, said);

    // Any other version is the index's alone, and does not keep the app's away.
    let (ok, _, err) = kition(&missing, &["kit", "install", "fake@0.2.0"]);
    assert!(!ok && err.contains("the kit index is needed to install a kit"), "{err}");
    std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    let (ok, out, err) = kition(&missing, &["kit", "install", "fake@0.1.0", "other", "fake@0.2.0"]);
    assert!(!ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    for name in ["other", "fake"] {
        assert!(err.contains(&format!("{name}: the kit index is needed to install it")), "{err}");
    }
    assert!(err.contains("2 of 3 kits failed: other, fake"), "{err}");
}

/// `available` is what an install would bring here, and an index that a person names is all there is to
/// say of a kit, for the list as for an install.
#[test]
fn a_kit_that_cannot_be_had_is_not_listed_as_available() {
    let scene = Scene::new();
    write(&scene.home, &scene.pins.to_string());
    // What is listed of the kit as JSON, and in the table under INSTALLED and LATEST.
    let listed = |index: &str, args: &[&str]| {
        let list = |more: &[&str]| run(kition(&scene.home).args(["kit", "list"]).args(args).args(more).env("KITION_INDEX", index));
        let ((ok, json, err), (_, table, advice)) = (list(&["--json"]), list(&[]));
        assert!(ok, "{err}");
        let listed: Value = serde_json::from_str(&json).unwrap();
        let kit = &listed["kits"][0];
        let row = table.lines().find(|line| line.starts_with("fake")).unwrap();
        let cells: Vec<&str> = row.split("  ").map(str::trim).filter(|cell| !cell.is_empty()).collect();
        let nothing_runs = advice.contains("none of these runs on this machine");
        assert_eq!(nothing_runs, kit["state"] == "unavailable", "{table}{advice}");
        assert!(!nothing_runs || !advice.contains("the first time"), "{advice}");
        json!([listed["host"]["name"], kit["state"], kit["wanted"], kit["latest"], kit["upgrade"], cells[2], cells[4]])
    };
    for (what, field, value) in [("another protocol", "protocol", json!("kition-kit/99")), ("no program for this machine", "platforms", json!({}))] {
        write(&scene.home, &scene.pins.to_string());
        let index = &scene.index_with(|kit| {
            for version in ["0.1.0", "0.2.0"] {
                kit["versions"][version][field] = value.clone();
            }
        });
        let unavailable = json!([null, "unavailable", null, null, false, "unavailable", "-"]);
        assert_eq!(
            listed(index, &[]),
            json!(["Kition Desktop", "available", "0.1.0", null, false, "available", "-"]),
            "{what}: the app's list has it"
        );
        assert_eq!(listed(index, &["--index", index]), unavailable, "{what}");
        assert_eq!(listed(index, &["--index", &scene.index]), json!([null, "available", null, "0.2.0", false, "-", "0.2.0"]), "{what}");
        std::fs::remove_file(scene.home.join("kits/host.json")).unwrap();
        assert_eq!(listed(index, &[]), unavailable, "{what}");
        scene.put("0.1.0");
        assert_eq!(listed(index, &[]), json!([null, "downloaded", null, null, false, "0.1.0", "-"]), "{what}");
        assert_eq!(listed(&scene.index, &[]), json!([null, "downloaded", null, "0.2.0", true, "0.1.0 (upgrade)", "0.2.0"]), "{what}");
        std::fs::remove_dir_all(scene.home.join("kits/fake")).unwrap();
    }
}

/// A pipe in the place of a file that `kition` keeps or reads has nobody at its other end: it counts as a
/// damaged one, and no command waits for it.
#[cfg(unix)]
#[test]
fn a_pipe_in_the_place_of_a_file_is_not_waited_for() {
    let scene = Scene::new();
    scene.put("0.1.0");
    let list = || {
        let mut command = kition(&scene.home);
        command.args(["kit", "list"]).env("KITION_INDEX", &scene.index);
        command
    };
    assert!(run(&mut list()).0);
    let kept = std::fs::read_dir(scene.home.join("cache")).unwrap().next().unwrap().unwrap().path();
    std::fs::remove_file(&kept).unwrap();
    std::fs::remove_file(&scene.index).unwrap();
    let place = |file: &str| scene.home.join(file);
    std::fs::create_dir_all(place("desktop/bin")).unwrap();
    std::fs::create_dir_all(place("kits/fake/0.2.0")).unwrap();
    for pipe in [place("kits/host.json"), place("kits/fake/pinned"), place("kits/fake/0.2.0/kit.json"), place("desktop/bin/current"), kept] {
        let _starting = support::starting();
        assert!(Command::new("mkfifo").arg(&pipe).status().unwrap().success(), "{}", pipe.display());
    }
    let answered = |command: &mut Command| {
        let _starting = support::starting();
        let start = Instant::now();
        let output = kition_cli::run::within(command, Duration::from_secs(60)).unwrap();
        assert!(start.elapsed() < Duration::from_secs(30), "{:?}", start.elapsed());
        (output.status.code(), String::from_utf8_lossy(&output.stdout).into_owned(), String::from_utf8_lossy(&output.stderr).into_owned())
    };
    let (code, out, err) = answered(&mut list());
    assert!(code == Some(0) && out.contains("0.1.0"), "the version that is whole is in use: {out}{err}");
    // The fake kit is no program, and the index is gone: doctor says both, and ends as it does then.
    let mut doctor = kition(&scene.home);
    let (code, out, err) =
        answered(doctor.args(["doctor", "--json"]).current_dir(&scene.workspace).env("PATH", "/usr/bin:/bin").env("HOME", &scene.workspace));
    let report: Value = serde_json::from_str(&out).unwrap_or_else(|why| panic!("{why}: {out}{err}"));
    let status = |name: &str| report["checks"].as_array().unwrap().iter().find(|check| check["name"] == name).unwrap()["status"].clone();
    assert_eq!((code, status("home"), status("index"), status("kit fake")), (Some(1), json!("ok"), json!("fail"), json!("fail")), "{out}");
    // Its input ends at once, and with it the server.
    let (code, out, err) = answered(scene.mcp().arg("--workspace").arg(&scene.workspace));
    assert_eq!((code, out.as_str()), (Some(0), ""), "{err}");
}
