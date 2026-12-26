//! `kits/host.json` (`kition_cli::host_pins`), which Kition Desktop leaves in the Kition home: `kition mcp`
//! installs a kit that is not there at the version the app wants, without the kit index when it
//! cannot be read, and a file that does not count changes nothing.

mod support;

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use kition_cli::home::{Home, platform};
use kition_cli::host_pins::HostPins;
use kition_cli::store::Store;
use serde_json::{Value, json};
use support::{IndexBuilder, Server, integrity, kit_archive, kition};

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
}

/// The kit `fake` in versions 0.1.0 and 0.2.0, in a registry and an index of its own, a home, and an app that
/// wants 0.1.0.
struct Scene {
    server: Server,
    index: String,
    home: PathBuf,
    workspace: PathBuf,
    pins: Value,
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
        Self { server: Server::start(&served), index: index.display().to_string(), home, workspace, pins, _dir: dir }
    }

    /// An agent names the file of the kit, once `started` has seen what `kition mcp` says of itself; the
    /// versions installed after that. The kit is no program, so the call itself fails.
    fn named(&self, index: &str, started: impl FnOnce(&Value)) -> Vec<String> {
        let mut child = kition(&self.home)
            .args(["mcp", "--index", index, "--workspace"])
            .arg(&self.workspace)
            .env("KITION_NPM_REGISTRY", self.server.url(""))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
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
        ask(2, "tools/call", json!({ "name": "kit_inspect", "arguments": { "path": "a.kfake" } }));
        drop(stdin);
        child.wait().unwrap();
        self.installed()
    }

    fn installed(&self) -> Vec<String> {
        let kit = Store::new(Home::at(&self.home)).kit("fake");
        kit.into_iter().flat_map(|kit| kit.versions).map(|installed| installed.version.to_string()).collect()
    }

    /// Puts `version` in the store as another program does, with one rename.
    fn put(&self, version: &str) {
        support::kit_folder(&self.home, "staged", &support::manifest("fake", version, P, "kfake", "kition-fake"), b"no program");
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
