//! `kition agent add/remove/list` on Windows, where npm installs an agent's command as a `.cmd`: stand-ins for
//! `claude` and `codex` log how they were run, and the home folder is the test's own. What of a registration
//! is the same on every system is in `agent.rs`.
#![cfg(windows)]

mod support;

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use support::{kition, run};

/// Logs `<folder>|<arguments>`, and refuses while a file named as itself with `.refuses` is beside it.
const STUB: &str = "@>>\"%STUB_LOG%\" echo %CD%^|%*\r\n@if exist \"%~dpn0.refuses\" (>&2 echo not now& exit /b 1)\r\n";

struct Scene {
    _dir: tempfile::TempDir,
    root: PathBuf,
    stubs: PathBuf,
    person: PathBuf,
    project: PathBuf,
}

impl Scene {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = support::real(dir.path());
        let [stubs, person, project] = ["stubs", "person", "project"].map(|name| root.join(name));
        for folder in [&stubs, &person, &project] {
            std::fs::create_dir_all(folder).unwrap();
        }
        for name in ["claude.cmd", "codex.cmd"] {
            std::fs::write(stubs.join(name), STUB).unwrap();
        }
        Self { _dir: dir, root, stubs, person, project }
    }

    /// `kition agent <args>` in the project folder with the stand-ins on the PATH, started by npm's launcher
    /// when that is given.
    fn agent(&self, args: &[&str], launcher: Option<&Value>) -> (bool, String, String) {
        let mut command = kition(&self.root.join("home"));
        if let Some(launcher) = launcher {
            command.env("KITION_LAUNCHER", launcher.to_string());
        }
        command.arg("agent").args(args).current_dir(&self.project);
        command.env("PATH", &self.stubs).env("USERPROFILE", &self.person).env("STUB_LOG", self.root.join("log"));
        run(command.env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME"))
    }

    /// What the stand-ins were given since this was asked last, without the quotes that `cmd` is given.
    fn logged(&self) -> Vec<String> {
        let log = self.root.join("log");
        let lines = std::fs::read_to_string(&log).unwrap_or_default().replace('"', "");
        let _ = std::fs::remove_file(&log);
        lines.lines().map(|line| line.trim_end().to_owned()).collect()
    }
}

fn kition_path() -> String {
    std::path::absolute(env!("CARGO_BIN_EXE_kition")).unwrap().display().to_string()
}

fn read(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn registers_through_the_commands_that_npm_installs() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());

    let (ok, out, err) = scene.agent(&["add", "claude"], None);
    assert!(ok, "{out}{err}");
    assert_eq!(scene.logged(), [format!("{project}|mcp add -s local kition -- {kition} mcp --workspace {project}")]);
    let (ok, out, err) = scene.agent(&["add", "codex"], None);
    assert!(ok, "{out}{err}");
    assert_eq!(scene.logged(), [format!("{project}|mcp add kition -- {kition} mcp")]);

    // npx is a script too, which an agent cannot start by itself.
    let npx = json!({ "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": kition });
    let (ok, out, err) = scene.agent(&["add", "codex"], Some(&npx));
    assert!(ok, "{out}{err}");
    assert_eq!(scene.logged(), [format!("{project}|mcp add kition -- cmd /c npx -y @kition/cli mcp")]);

    std::fs::write(scene.stubs.join("codex.refuses"), "").unwrap();
    let (ok, out, err) = scene.agent(&["add", "codex"], None);
    assert!(!ok && out.contains("not now"), "the agent's refusal is passed on: {out}{err}");

    std::fs::remove_file(scene.stubs.join("claude.cmd")).unwrap();
    let (ok, _, err) = scene.agent(&["add", "claude"], None);
    assert!(!ok && err.contains("Claude Code is not on the PATH"), "{err}");
}

/// Claude Code names a folder with `/` in its file, also on Windows: the registration there is that folder's.
#[test]
fn a_registration_that_claude_code_keeps_for_the_folder_is_renewed() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    let old = json!({ "type": "stdio", "command": r"C:\old\kition.exe", "args": ["mcp", "--app", "studio", "--workspace", project], "env": {} });
    let kept = json!({ "projects": { project.replace('\\', "/"): { "mcpServers": { "kition": old } } } });
    std::fs::write(scene.person.join(".claude.json"), kept.to_string()).unwrap();

    let (ok, out, err) = scene.agent(&["add", "claude"], None);
    assert!(ok, "{out}{err}");
    let added = format!("{project}|mcp add -s local kition -- {kition} mcp --app studio --workspace {project}");
    assert_eq!(scene.logged(), [format!("{project}|mcp remove kition -s local"), added]);
}

#[test]
fn registers_with_cursor_in_its_mcp_json() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    let file = scene.project.join(".cursor").join("mcp.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, r#"{ "mcpServers": { "other": { "command": "other-server" } } }"#).unwrap();

    let (ok, out, err) = scene.agent(&["add", "cursor"], None);
    assert!(ok, "{out}{err}");
    let servers = json!({ "other": { "command": "other-server" }, "kition": { "command": kition, "args": ["mcp", "--workspace", project] } });
    assert_eq!(read(&file)["mcpServers"], servers);
    let (ok, out, err) = scene.agent(&["add", "cursor", "--scope", "user"], None);
    assert!(ok && scene.person.join(".cursor").join("mcp.json").is_file(), "{out}{err}");
    let (ok, out, err) = scene.agent(&["list"], None);
    assert!(ok && out.matches("Cursor:").count() == 2, "{out}{err}");

    let (ok, out, err) = scene.agent(&["remove", "cursor"], None);
    assert!(ok, "{out}{err}");
    assert_eq!(read(&file)["mcpServers"], json!({ "other": { "command": "other-server" } }));
}
