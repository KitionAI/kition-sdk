//! How this `kition` was started, and the command that starts it again: what `kition agent add`
//! registers with an agent and what `kition doctor` looks for on the PATH.
//!
//! Run directly (installed by `install.sh`, or a build), that command is this executable's own
//! path. Kition Desktop puts it in a folder of its version, which goes when another version comes: the
//! command is then the path beside those folders, which starts whichever version is there, however
//! this process was started. Started
//! by the npm package `@kition/cli`, a Node launcher, the executable lives inside `node_modules`,
//! and for `npx` inside npm's cache, which npm may clear. The launcher says how it was started in
//! `KITION_LAUNCHER`, a JSON object (packages/kition/src/resolve.ts):
//!
//! ```json
//! { "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": "/…/@kition/cli-darwin-arm64/bin/kition" }
//! { "via": "npm", "command": ["/opt/homebrew/bin/kition"], "executable": "/…/bin/kition" }
//! ```
//!
//! `command` starts this kition again, its arguments to follow: `npx -y @kition/cli`, or npm's
//! `kition` command (the global one, `<prefix>/bin/kition` or `<prefix>\kition.cmd`, or a
//! project's `node_modules/.bin/kition`). `executable` is the program the launcher started: the
//! variable is taken only when that is this executable, so a value inherited by another kition is
//! ignored.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use semver::Version;
use serde::Deserialize;

use crate::home::{Home, executable_name};

/// The environment variable the npm launcher sets (sdk.json `binaries.cli.launcher`).
pub const LAUNCHER_VARIABLE: &str = "KITION_LAUNCHER";

/// How this kition was started.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Started {
    /// Directly, from its own path, or from the one that stays when Kition Desktop brings another
    /// version.
    Itself(PathBuf),
    /// Through npx, from npm's cache: `command` is `npx -y @kition/cli`.
    Npx { command: Vec<String> },
    /// Through npm's `kition` command, global or a project's.
    Npm { command: PathBuf },
}

#[derive(Deserialize)]
struct Launcher {
    via: String,
    command: Vec<String>,
    executable: PathBuf,
}

/// Whether two paths name the same file.
pub fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// How long the path that stays is waited for when it is asked for its version.
const ANSWERS: Duration = Duration::from_secs(5);

/// Why the path that stays in `bin`, Kition Desktop's folder in a home, starts no kition of the version that
/// `current` there names, when it does not. It is started once, as the app that is given it will: a file
/// that is there and may be run says nothing of what it is.
pub fn desktop_problem(bin: &Path) -> Option<String> {
    let name = executable_name("kition");
    let entry = bin.join(&name);
    let shown = entry.display();
    if !entry.is_file() {
        return Some(format!("there is no kition at {shown}, where Kition Desktop puts it"));
    }
    match named_version(bin, &name).and_then(|named| Some((named, stated_version(&entry, ANSWERS)?))) {
        Some((named, stated)) if named == stated => None,
        Some((named, stated)) => Some(format!("the kition at {shown}, where Kition Desktop puts it, is {stated} and not {named}")),
        None => Some(format!("the kition at {shown}, where Kition Desktop puts it, does not start")),
    }
}

/// The version `current` in `bin` names, when its program, `name`, is there.
fn named_version(bin: &Path, name: &str) -> Option<Version> {
    let current = std::fs::read_to_string(bin.join("current")).ok()?;
    let version = Version::parse(current.trim()).ok()?;
    bin.join(version.to_string()).join(name).is_file().then_some(version)
}

/// The version the program at `path` states when it is started with `--version`, as `kition` does; `None`
/// when it does not start, states none or takes longer than `within`.
fn stated_version(path: &Path, within: Duration) -> Option<Version> {
    let until = Instant::now() + within;
    let mut child = Command::new(path).arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let (send, said) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        // Not joined: a program it started may keep the pipe open.
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = BufReader::new(stdout.take(4096)).read_line(&mut line);
            let _ = send.send(line);
        });
    }
    let line = said.recv_timeout(within).unwrap_or_default();
    let ended = loop {
        match child.try_wait() {
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            Ok(Some(status)) => break status.success(),
            _ => break false,
        }
    };
    if !ended {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }
    Version::parse(line.strip_prefix("kition ")?.split_whitespace().next()?).ok()
}

/// The version of the `kition` at `path`, told by where it is: a version's folder of Kition Desktop, or the
/// package npm put it in. `None` when that does not say. The program is not started: it is a stranger's.
pub fn found_version(path: &Path) -> Option<String> {
    let real = std::fs::canonicalize(path).ok()?;
    let folder = real.parent()?;
    let desktop = || {
        let name = folder.file_name()?.to_str()?;
        (folder.parent()?.ends_with("desktop/bin") && Version::parse(name).is_ok()).then(|| name.to_owned())
    };
    let package = |folder: &Path| -> Option<String> {
        let package: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("package.json")).ok()?).ok()?;
        (package["name"] == "@kition/cli").then(|| package["version"].as_str().map(str::to_owned))?
    };
    // npm's is a link into the package, or on Windows a script beside `node_modules`.
    let npm = || real.ancestors().skip(1).take(4).find_map(package).or_else(|| package(&path.parent()?.join("node_modules/@kition/cli")));
    desktop().or_else(npm)
}

impl Started {
    /// This process: `KITION_LAUNCHER` read against its own executable.
    pub fn detect() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|error| format!("cannot tell where this kition is: {error}"))?;
        let exe = std::path::absolute(&exe).unwrap_or(exe);
        Ok(Self::from_launcher(std::env::var(LAUNCHER_VARIABLE).ok().as_deref(), &exe))
    }

    /// How the kition at `exe` was started, given `KITION_LAUNCHER`'s value. A value that is not
    /// the launcher's JSON, or that names another executable, is not taken: `exe` was started
    /// itself.
    pub fn from_launcher(value: Option<&str>, exe: &Path) -> Self {
        // npm's launcher runs this one only while its KITION_BINARY names it, which the command npm
        // gives does not say.
        if let Some(home) = Home::of_desktop_command(exe) {
            return Self::Itself(home.desktop_bin().join(executable_name("kition")));
        }
        let itself = || Self::Itself(exe.to_path_buf());
        let Some(launcher) = value.and_then(|value| serde_json::from_str::<Launcher>(value).ok()) else { return itself() };
        if !same_file(&launcher.executable, exe) || launcher.command.iter().any(String::is_empty) {
            return itself();
        }
        match (launcher.via.as_str(), launcher.command.as_slice()) {
            ("npx", [program, ..]) if program == "npx" => Self::Npx { command: launcher.command },
            ("npm", [command]) if Path::new(command).is_absolute() => Self::Npm { command: PathBuf::from(command) },
            _ => itself(),
        }
    }

    /// Why the command that starts this kition again does not work, when it does not: its file went, or
    /// the path that Kition Desktop keeps beside the versions starts none.
    pub fn problem(&self) -> Option<String> {
        let Self::Itself(exe) = self else { return None };
        if let Some(bin) = exe.parent().filter(|bin| bin.ends_with("desktop/bin") && bin.join("current").is_file()) {
            return desktop_problem(bin).map(|problem| format!("{problem}: open Kition, which puts it back, then run this again"));
        }
        (!exe.is_file())
            .then(|| format!("this kition was started from {}, which is gone: run this again with the kition there is now", exe.display()))
    }

    /// The command that starts this kition again (its arguments follow), as an agent is to run it:
    /// the program and its first arguments. On Windows, `npx` and npm's `kition.cmd` are batch
    /// files, which a program cannot start by itself, so they go through `cmd /c`.
    pub fn command(&self, windows: bool) -> (String, Vec<String>) {
        let words: Vec<String> = match self {
            Self::Itself(exe) => return (exe.display().to_string(), Vec::new()),
            Self::Npx { command } => command.clone(),
            Self::Npm { command } => vec![command.display().to_string()],
        };
        let batch = |program: &str| {
            let lower = program.to_ascii_lowercase();
            lower == "npx" || lower.ends_with(".cmd") || lower.ends_with(".bat")
        };
        if windows && batch(&words[0]) {
            return ("cmd".to_owned(), ["/c".to_owned()].into_iter().chain(words).collect());
        }
        let mut words = words.into_iter();
        let program = words.next().unwrap_or_default();
        (program, words.collect())
    }

    /// Whether npm's `kition` command is a project's (`node_modules/.bin/kition`), not the global one.
    pub fn is_project_command(command: &Path) -> bool {
        let mut names = command.components().rev().skip(1).map(|part| part.as_os_str().to_string_lossy().into_owned());
        names.next().as_deref() == Some(".bin") && names.next().as_deref() == Some("node_modules")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launcher(via: &str, command: &[&str], executable: &Path) -> String {
        serde_json::json!({ "via": via, "command": command, "executable": executable }).to_string()
    }

    #[test]
    fn takes_the_launchers_word_only_for_this_executable() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("kition");
        std::fs::write(&exe, "").unwrap();
        let other = dir.path().join("other-kition");
        std::fs::write(&other, "").unwrap();

        assert_eq!(Started::from_launcher(None, &exe), Started::Itself(exe.clone()));
        assert_eq!(Started::from_launcher(Some("not json"), &exe), Started::Itself(exe.clone()));
        let npx = launcher("npx", &["npx", "-y", "@kition/cli"], &exe);
        assert_eq!(Started::from_launcher(Some(&npx), &exe), Started::Npx { command: vec!["npx".into(), "-y".into(), "@kition/cli".into()] });
        assert_eq!(Started::from_launcher(Some(&npx), &other), Started::Itself(other.clone()), "inherited by another kition");
        let shim = dir.path().join("bin").join("kition");
        let npm = launcher("npm", &[&shim.display().to_string()], &exe);
        assert_eq!(Started::from_launcher(Some(&npm), &exe), Started::Npm { command: shim.clone() });
        assert_eq!(Started::from_launcher(Some(&launcher("npm", &["kition"], &exe)), &exe), Started::Itself(exe.clone()), "a relative command");
        assert_eq!(Started::from_launcher(Some(&launcher("yarn", &["yarn", "kition"], &exe)), &exe), Started::Itself(exe.clone()));
    }

    #[test]
    fn a_command_the_desktop_app_put_there_is_started_from_the_path_that_stays() {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::at(dir.path());
        let bin = home.desktop_bin();
        let program = |version: &str| bin.join(version).join(executable_name("kition"));
        for version in ["1.0.0", "notes"] {
            std::fs::create_dir_all(bin.join(version)).unwrap();
            std::fs::write(program(version), "").unwrap();
        }
        let itself = Started::Itself;
        let entry = bin.join(executable_name("kition"));
        assert_eq!(Started::from_launcher(None, &program("1.0.0")), itself(program("1.0.0")), "nothing says which version to run");
        std::fs::write(bin.join("current"), "1.0.0\n").unwrap();
        assert_eq!(Started::from_launcher(None, &program("1.0.0")), itself(entry.clone()));
        assert_eq!(Started::from_launcher(None, &program("notes")), itself(program("notes")), "not a version's folder");
        let elsewhere = dir.path().join("bin/1.0.0").join(executable_name("kition"));
        assert_eq!(Started::from_launcher(None, &elsewhere), itself(elsewhere.clone()));
        #[cfg(unix)]
        {
            // macOS names the link a program was started through.
            std::os::unix::fs::symlink(program("1.0.0"), &entry).unwrap();
            let real = Home::at(std::fs::canonicalize(dir.path()).unwrap()).desktop_bin().join("kition");
            assert_eq!(Started::from_launcher(None, &entry), itself(real));
        }
    }

    #[test]
    fn a_kition_that_is_gone_is_the_desktop_apps_only_in_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("build").join(executable_name("kition"));
        let problem = Started::Itself(exe.clone()).problem().unwrap();
        assert!(problem.contains("is gone") && !problem.contains("Desktop"), "{problem}");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        assert_eq!(Started::Itself(exe).problem(), None);

        let bin = Home::at(dir.path()).desktop_bin();
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("current"), "1.0.0\n").unwrap();
        let problem = Started::Itself(bin.join(executable_name("kition"))).problem().unwrap();
        assert!(problem.contains("where Kition Desktop puts it") && problem.contains("open Kition"), "{problem}");
        assert_eq!(Started::Npx { command: vec!["npx".into()] }.problem(), None);
    }

    #[test]
    fn current_names_a_version_that_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path();
        std::fs::create_dir_all(bin.join("1.0.0")).unwrap();
        std::fs::write(bin.join("1.0.0").join("kition.exe"), "").unwrap();
        assert_eq!(named_version(bin, "kition.exe"), None, "no file");
        for (current, there) in [("", false), ("./1.0.0", false), ("1.0", false), ("2.0.0\n", false), ("1.0.0\r\n", true), ("1.0.0", true)] {
            std::fs::write(bin.join("current"), current).unwrap();
            assert_eq!(named_version(bin, "kition.exe"), there.then(|| Version::new(1, 0, 0)), "{current:?}");
        }
    }

    #[test]
    fn a_kition_found_somewhere_is_known_by_where_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let put = |name: &str, text: &str| {
            let file = dir.path().join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
            file
        };
        assert_eq!(found_version(&put("home/desktop/bin/1.2.3/kition", "")).as_deref(), Some("1.2.3"));
        assert_eq!(found_version(&put("some/bin/1.2.3/kition", "")), None);
        assert_eq!(found_version(&put("tools/kition", "")), None);
        // npm's on Windows, then elsewhere, and a package of another name.
        put("npm/node_modules/@kition/cli/package.json", r#"{ "name": "@kition/cli", "version": "0.1.0" }"#);
        assert_eq!(found_version(&put("npm/kition.cmd", "")).as_deref(), Some("0.1.0"));
        assert_eq!(found_version(&put("npm/node_modules/@kition/cli/bin/kition.js", "")).as_deref(), Some("0.1.0"));
        put("other/package.json", r#"{ "name": "kition", "version": "3.0.0" }"#);
        assert_eq!(found_version(&put("other/bin/kition", "")), None);
        assert_eq!(found_version(&dir.path().join("nothing")), None);
    }

    #[test]
    fn the_command_goes_through_cmd_on_windows_for_batch_files() {
        let npx = Started::Npx { command: vec!["npx".into(), "-y".into(), "@kition/cli".into()] };
        assert_eq!(npx.command(false), ("npx".to_owned(), vec!["-y".to_owned(), "@kition/cli".to_owned()]));
        assert_eq!(npx.command(true), ("cmd".to_owned(), vec!["/c".to_owned(), "npx".to_owned(), "-y".to_owned(), "@kition/cli".to_owned()]));
        let global = Started::Npm { command: PathBuf::from("/opt/npm/bin/kition") };
        assert_eq!(global.command(false), ("/opt/npm/bin/kition".to_owned(), Vec::new()));
        let windows = Started::Npm { command: PathBuf::from(r"C:\Users\me\AppData\Roaming\npm\kition.cmd") };
        assert_eq!(windows.command(true).0, "cmd");
        assert_eq!(windows.command(true).1, vec!["/c".to_owned(), r"C:\Users\me\AppData\Roaming\npm\kition.cmd".to_owned()]);
        let itself = Started::Itself(PathBuf::from("/home/me/.kition/bin/kition"));
        assert_eq!(itself.command(true), ("/home/me/.kition/bin/kition".to_owned(), Vec::new()));
    }

    #[test]
    fn tells_a_projects_command_from_the_global_one() {
        assert!(Started::is_project_command(Path::new("/work/app/node_modules/.bin/kition")));
        assert!(!Started::is_project_command(Path::new("/opt/npm/bin/kition")));
    }
}
