//! The `kition` that Kition Desktop put in a Kition home (`desktop/bin/<version>/`), on every system: it uses that
//! home, holds its version while it runs, and gives an agent the path that stays only when one is there.

mod support;

use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use serde_json::{Value, json};
use support::{isolate, kition, run};

/// The version the program states, which the app's folder of it has.
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// A home that Kition Desktop put this `kition` in.
struct Scene {
    dir: tempfile::TempDir,
    bin: PathBuf,
}

impl Scene {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("Ana Li").join("desktop").join("bin");
        let scene = Self { dir, bin };
        put(&scene.program());
        scene.names(VERSION);
        scene
    }

    fn home(&self) -> PathBuf {
        self.dir.path().join("Ana Li")
    }

    fn program(&self) -> PathBuf {
        self.bin.join(VERSION).join(name())
    }

    /// The file that the version's running programs hold.
    fn held(&self) -> PathBuf {
        self.bin.join(format!("{VERSION}.use"))
    }

    /// `current` names `version`.
    fn names(&self, version: &str) {
        std::fs::write(self.bin.join("current"), format!("{version}\n")).unwrap();
    }

    /// The path that stays.
    fn entry(&self) -> PathBuf {
        self.bin.join(name())
    }

    fn command(&self, home: &Path) -> Command {
        let mut command = Command::new(self.program());
        command.env("KITION_HOME", home).env_remove("KITION_LAUNCHER");
        isolate(&mut command, home);
        command.env("KITION_INDEX", self.dir.path().join("no-index.json"));
        command
    }

    /// The home `command` says that it uses, and what it wrote to stderr.
    fn used(&self, command: &mut Command) -> (PathBuf, String) {
        let (ok, out, err) = run(command.args(["kit", "list", "--json"]));
        assert!(ok, "{out}{err}");
        let listed: Value = serde_json::from_str(&out).unwrap();
        (std::fs::canonicalize(listed["home"].as_str().unwrap()).unwrap(), err)
    }
}

fn name() -> String {
    format!("kition{}", std::env::consts::EXE_SUFFIX)
}

fn put(program: &Path) {
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    let built = env!("CARGO_BIN_EXE_kition");
    std::fs::hard_link(built, program).or_else(|_| std::fs::copy(built, program).map(|_| ())).unwrap();
}

#[test]
fn it_uses_the_home_it_is_in() {
    let scene = Scene::new();
    let other = scene.dir.path().join("other");
    std::fs::create_dir_all(&other).unwrap();
    let own = std::fs::canonicalize(scene.home()).unwrap();

    let (home, said) = scene.used(&mut scene.command(&other));
    assert_eq!(home, own);
    assert_eq!(said.matches("not the one KITION_HOME names").count(), 1, "{said}");
    let (home, said) = scene.used(scene.command(&other).env_remove("KITION_HOME"));
    assert!(home == own && !said.contains("KITION_HOME"), "{said}");
    let (home, said) = scene.used(&mut scene.command(&scene.home()));
    assert!(home == own && !said.contains("KITION_HOME"), "{said}");

    // Any other kition goes by the variable, whose folder may be given from where it is started.
    std::fs::remove_file(scene.bin.join("current")).unwrap();
    let mut command = scene.command(Path::new("other"));
    let (home, said) = scene.used(command.current_dir(scene.dir.path()));
    assert!(home == std::fs::canonicalize(&other).unwrap() && !said.contains("KITION_HOME"), "{said}");
}

#[test]
fn it_holds_its_version_while_it_runs() {
    let scene = Scene::new();
    let mut child = scene
        .command(&scene.home())
        .args(["mcp", "--no-relay", "--workspace"])
        .arg(scene.dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, "{}", json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" })).unwrap();
    let mut answer = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut answer).unwrap();
    assert!(answer.contains("\"id\":1"), "{answer}");

    let used = File::options().read(true).write(true).open(scene.held()).unwrap();
    assert!(used.try_lock().is_err(), "the app would delete a version that runs");
    // Another one beside it holds it too.
    let (ok, out, err) = run(scene.command(&scene.home()).arg("--version"));
    assert!(ok, "{out}{err}");
    drop(stdin);
    assert!(child.wait().unwrap().success());
    used.try_lock().unwrap();
}

/// Kition Desktop has a version's file alone while it deletes the version: a kition that starts then waits,
/// and goes on only when it is still there.
#[test]
fn a_version_that_is_being_deleted_does_not_start() {
    let scene = Scene::new();
    let used = scene.held();
    let deleting = || {
        let file = File::options().read(true).write(true).create(true).truncate(false).open(&used).unwrap();
        file.try_lock().unwrap();
        file
    };
    let start = || {
        let mut command = scene.command(&scene.home());
        let mut child = command.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert!(child.try_wait().unwrap().is_none(), "it did not wait");
        child
    };
    let ended = |child: Child| {
        let ended = child.wait_with_output().unwrap();
        (ended.status.success(), String::from_utf8(ended.stdout).unwrap(), String::from_utf8(ended.stderr).unwrap())
    };
    let refused = |(ok, out, err): (bool, String, String)| {
        assert!(!ok && out.is_empty() && err.contains(&format!("replacing or removing this kition ({VERSION}): start it again")), "{out}{err}");
    };

    let alone = deleting();
    let child = start();
    drop(alone);
    let (ok, out, err) = ended(child);
    assert!(ok && out.starts_with("kition ") && err.is_empty(), "the version stayed: {out}{err}");

    let alone = deleting();
    refused(ended(start()));
    drop(alone);

    // A home whose disk has no locks is no reason to stop.
    #[cfg(unix)]
    {
        std::fs::remove_file(&used).unwrap();
        std::os::unix::fs::symlink(scene.dir.path().join("nowhere/file"), &used).unwrap();
        let (ok, out, err) = run(scene.command(&scene.home()).arg("--version"));
        assert!(ok, "{out}{err}");
        std::fs::remove_file(&used).unwrap();
    }

    // Windows deletes no program that runs.
    #[cfg(unix)]
    {
        let alone = deleting();
        let child = start();
        std::fs::remove_file(scene.program()).unwrap();
        drop(alone);
        refused(ended(child));
        assert!(used.is_file(), "another program may have this file now");
    }
}

/// An agent is never given a path that starts nothing.
#[test]
fn the_path_that_stays_is_registered_only_when_it_is_there() {
    let scene = Scene::new();
    let person = scene.dir.path().join("person");
    std::fs::create_dir_all(&person).unwrap();
    let file = person.join(".cursor").join("mcp.json");
    let add = |launcher: Option<&Value>| {
        let mut command = scene.command(&scene.home());
        if let Some(launcher) = launcher {
            command.env("KITION_LAUNCHER", launcher.to_string());
        }
        run(command.args(["agent", "add", "cursor", "--scope", "user"]).env("HOME", &person).env("USERPROFILE", &person))
    };
    let (ok, _, err) = add(None);
    assert!(!ok && err.contains("there is no kition at") && err.contains("open Kition"), "{err}");
    assert!(!file.exists(), "nothing was registered");

    put(&scene.entry());
    let npx = json!({ "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": scene.program() });
    for launcher in [None, Some(&npx)] {
        let (ok, out, err) = add(launcher);
        assert!(ok, "{out}{err}");
        let config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let command = PathBuf::from(config["mcpServers"]["kition"]["command"].as_str().unwrap());
        assert_eq!(command.file_name(), scene.entry().file_name());
        assert_eq!(std::fs::canonicalize(command.parent().unwrap()).unwrap(), std::fs::canonicalize(&scene.bin).unwrap());
        std::fs::remove_file(&file).unwrap();
    }

    // A kition elsewhere is still registered by its own path.
    let (ok, out, err) =
        run(kition(&scene.home()).args(["agent", "add", "cursor", "--scope", "user"]).env("HOME", &person).env("USERPROFILE", &person));
    assert!(ok, "{out}{err}");
}

/// The path that stays is there and starts no kition of the version `current` names. It is started once to
/// tell; the registration the app has, which works, stays.
#[test]
fn a_path_that_starts_nothing_is_not_registered() {
    let scene = Scene::new();
    let file = scene.dir.path().join(".cursor").join("mcp.json");
    let works = json!({ "mcpServers": { "kition": { "command": "npx", "args": ["-y", "@kition/cli", "mcp"] } } }).to_string();
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, &works).unwrap();
    let add = || {
        let mut command = scene.command(&scene.home());
        run(command.args(["agent", "add", "cursor", "--scope", "user"]).env("HOME", scene.dir.path()).env("USERPROFILE", scene.dir.path()))
    };
    let refused = |why: &str| {
        let (ok, _, err) = add();
        assert!(!ok && err.contains(why) && err.contains(": open Kition"), "{why}: {err}");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), works, "{why}");
    };
    put(&scene.entry());
    for current in ["", &format!("../{VERSION}"), "9.9.9"] {
        scene.names(current);
        refused("does not start");
    }
    put(&scene.bin.join("9.9.9").join(name()));
    refused(&format!("is {VERSION} and not 9.9.9"));
    scene.names(VERSION);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // No program, an empty one, another's and one that never answers.
        let scripts =
            [(0o644, "#!/bin/sh\necho kition 0.0.1\n"), (0o755, ""), (0o755, "#!/bin/sh\necho hello\n"), (0o755, "#!/bin/sh\nexec sleep 600\n")];
        for (mode, script) in scripts {
            std::fs::remove_file(scene.entry()).unwrap();
            std::fs::write(scene.entry(), script).unwrap();
            std::fs::set_permissions(scene.entry(), std::fs::Permissions::from_mode(mode)).unwrap();
            refused("does not start");
        }
        std::fs::remove_file(scene.entry()).unwrap();
        put(&scene.entry());
    }
    let (ok, out, err) = add();
    assert!(ok, "{out}{err}");
    let config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert!(config["mcpServers"]["kition"]["command"].as_str().unwrap().ends_with(&name()), "{config}");
}

/// Its folder is not on the PATH, and is not to be: other apps have its path.
#[test]
fn the_doctor_does_not_want_it_on_the_path() {
    let scene = Scene::new();
    put(&scene.entry());
    let (_, out, err) = run(scene.command(&scene.home()).args(["doctor", "--json"]).env("PATH", scene.dir.path()));
    let report: Value = serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}{err}"));
    let status = |name: &str| report["checks"].as_array().unwrap().iter().find(|check| check["name"] == name).map(|check| check["status"].clone());
    assert_eq!(status("PATH"), Some(json!("info")), "{report}");
    assert_eq!(status("desktop"), Some(json!("ok")), "{report}");
    assert_eq!(status("desktop terminal"), Some(json!("info")), "{report}");
}
