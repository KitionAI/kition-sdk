//! `kition agent add/remove/list` against stand-ins for `claude` and `codex` (shell scripts that
//! log how they were run) and a home folder of the test's own: nothing reaches the person's real
//! agent configuration. Cursor's `mcp.json` is merged, keeping what else it holds.
//! On Windows: `agent_windows.rs`.
#![cfg(unix)]

mod support;

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use support::{isolate, kition, run};

/// A stand-in for `claude` and `codex` as far as a registration goes: it logs `<folder>|<arguments>` to
/// `$STUB_LOG` and writes what it is told to the file that agent keeps, which `kition` reads. Claude Code
/// takes no name that is there, and keeps its local scope under the folder of the repository; Codex writes
/// over it. Each line of the file `refuses` in the stand-in's own folder is a command it does not take once.
const STUB: &str = r#"#!/bin/sh
echo "$(pwd -P)|$*" >> "$STUB_LOG"
name="$(basename "$0")"
state="$0.d"
mkdir -p "$state"
did="$2"
shift 2
scope=local
case "$1 $2" in
  "-s "*) scope="$2"; shift 2 ;;
  "kition -s") scope="$3" ;;
esac
if [ "$(head -n 1 "$state/refuses" 2>/dev/null)" = "$did" ]; then
  left="$(tail -n +2 "$state/refuses")"
  echo "$left" > "$state/refuses"
  echo "not now" >&2
  exit 1
fi
case "$did" in
  add)
    if [ "$name" = claude ] && [ -s "$state/$scope" ]; then
      echo "MCP server kition already exists in $scope config" >&2
      exit 1
    fi
    command="$3"
    shift 3
    args=""
    for arg in "$@"; do args="$args${args:+, }\"$arg\""; done
    if [ "$name" = claude ]; then
      printf '"kition": {"type": "stdio", "command": "%s", "args": [%s], "env": {}}' "$command" "$args" > "$state/$scope"
    else
      printf '[mcp_servers.kition]\ncommand = "%s"\nargs = [%s]\n' "$command" "$args" > "$state/$scope"
    fi ;;
  remove)
    [ -s "$state/$scope" ] || { echo "no server named kition" >&2; exit 1; }
    : > "$state/$scope" ;;
  *) echo "it has no command $did" >&2; exit 2 ;;
esac
if [ "$name" = codex ]; then
  mkdir -p "$HOME/.codex"
  cat "$state/local" > "$HOME/.codex/config.toml"
  exit 0
fi
folder="$(pwd -P)"
up="$folder"
while [ "$up" != / ]; do
  if [ -e "$up/.git" ]; then folder="$up"; break; fi
  up="$(dirname "$up")"
done
user="$(cat "$state/user" 2>/dev/null)"
own="$(cat "$state/local" 2>/dev/null)"
printf '{"mcpServers": {%s}, "projects": {"%s": {"mcpServers": {%s}}}}\n' "$user" "$folder" "$own" > "$HOME/.claude.json"
"#;

struct Scene {
    _dir: tempfile::TempDir,
    root: PathBuf,
    stubs: PathBuf,
    person: PathBuf,
    project: PathBuf,
    log: PathBuf,
}

impl Scene {
    fn new() -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let stubs = root.join("stubs");
        let person = root.join("person");
        let project = root.join("project");
        for folder in [&stubs, &person, &project] {
            std::fs::create_dir_all(folder).unwrap();
        }
        for name in ["claude", "codex"] {
            std::fs::write(stubs.join(name), STUB).unwrap();
            std::fs::set_permissions(stubs.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let log = root.join("log");
        Self { _dir: dir, root, stubs, person, project, log }
    }

    /// `kition agent <args>` in the project folder, with the stand-ins on the PATH (`with_agents`)
    /// or not.
    fn agent(&self, args: &[&str], with_agents: bool) -> (bool, String, String) {
        self.agent_launched(args, with_agents, None)
    }

    /// The same, as the npm launcher starts kition: with `KITION_LAUNCHER` set to `launcher`.
    fn agent_launched(&self, args: &[&str], with_agents: bool, launcher: Option<&Value>) -> (bool, String, String) {
        let mut command = kition(&self.root.join("home"));
        if let Some(launcher) = launcher {
            command.env("KITION_LAUNCHER", launcher.to_string());
        }
        self.agent_of(command, args, with_agents)
    }

    /// The same, of the kition `command` starts.
    fn agent_of(&self, mut command: std::process::Command, args: &[&str], with_agents: bool) -> (bool, String, String) {
        run(self.around(command.arg("agent").args(args), with_agents))
    }

    /// `command` in the project folder, with this scene's home folder and PATH.
    fn around<'a>(&self, command: &'a mut std::process::Command, with_agents: bool) -> &'a mut std::process::Command {
        let path = if with_agents { format!("{}:/usr/bin:/bin", self.stubs.display()) } else { "/usr/bin:/bin".to_owned() };
        command.current_dir(&self.project).env("PATH", path).env("HOME", &self.person).env("STUB_LOG", &self.log);
        // Where a person has Claude Code and Codex keep their files instead.
        command.env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME")
    }

    /// The file that `agent` keeps its servers in (Cursor: the user's).
    fn file(&self, agent: &str) -> PathBuf {
        self.person.join(match agent {
            "claude" => ".claude.json",
            "codex" => ".codex/config.toml",
            _ => ".cursor/mcp.json",
        })
    }

    fn write(&self, agent: &str, text: &str) {
        std::fs::create_dir_all(self.file(agent).parent().unwrap()).unwrap();
        std::fs::write(self.file(agent), text).unwrap();
    }

    /// Registers the server `kition` that `words` start through the command of `agent`, as a person does.
    fn has(&self, agent: &str, scope: &[&str], words: &[&str]) {
        let mut command = std::process::Command::new(self.stubs.join(agent));
        let (ok, out, err) = run(self.around(command.args(["mcp", "add"]).args(scope).args(["kition", "--"]).args(words), true));
        assert!(ok, "{out}{err}");
        std::fs::remove_file(&self.log).unwrap();
    }

    /// The words that `agent` has saved for the server `kition`: Claude Code for the project folder.
    fn saved(&self, agent: &str) -> Option<Vec<String>> {
        if agent == "claude" {
            return words(&read(&self.file(agent))["projects"][self.project.to_str().unwrap()]["mcpServers"]["kition"]);
        }
        let text = std::fs::read_to_string(self.file(agent)).unwrap();
        let value = |name: &str| text.lines().find_map(|line| line.strip_prefix(name)).map(|value| serde_json::from_str::<Value>(value).unwrap());
        words(&json!({ "command": value("command = "), "args": value("args = ") }))
    }

    fn logged(&self) -> Vec<String> {
        std::fs::read_to_string(&self.log).unwrap_or_default().lines().map(str::to_owned).collect()
    }
}

fn kition_path() -> String {
    std::path::absolute(env!("CARGO_BIN_EXE_kition")).unwrap().display().to_string()
}

fn read(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The command of `entry` and its arguments.
fn words(entry: &Value) -> Option<Vec<String>> {
    let words = std::iter::once(entry.get("command")?).chain(entry.get("args")?.as_array()?);
    words.map(|word| word.as_str().map(str::to_owned)).collect()
}

#[test]
fn registers_with_claude_code_and_codex_through_their_commands() {
    let scene = Scene::new();
    let project = scene.project.display().to_string();
    let kition = kition_path();

    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok, "{out}{err}");
    let expected = format!("{project}|mcp add -s local kition -- {kition} mcp --workspace {project}");
    assert_eq!(scene.logged(), vec![expected], "run in the project folder, with this kition's absolute path");
    assert!(out.contains(&format!("ran: claude mcp add -s local kition -- {kition} mcp --workspace {project}")), "{out}");

    let (ok, out, err) = scene.agent(&["add", "claude", "--scope", "user"], true);
    assert!(ok, "{out}{err}");
    assert!(
        scene.logged()[1].ends_with(&format!("|mcp add -s user kition -- {kition} mcp")),
        "a user registration fixes no folder: {:?}",
        scene.logged()
    );

    let (ok, _, err) = scene.agent(&["add", "codex", "--scope", "project"], true);
    assert!(!ok && err.contains("Codex keeps its MCP servers for the user only"), "{err}");
    let (ok, out, err) = scene.agent(&["add", "codex"], true);
    assert!(ok, "{out}{err}");
    assert!(scene.logged()[2].ends_with(&format!("|mcp add kition -- {kition} mcp")), "{:?}", scene.logged());

    let (ok, out, _) = scene.agent(&["list"], true);
    assert!(ok && out.contains("Claude Code:") && out.contains(&format!("Codex: {kition} mcp\n")), "{out}");

    let (ok, out, err) = scene.agent(&["remove", "claude"], true);
    assert!(ok && out.contains("ran: claude mcp remove kition"), "{out}{err}");
    let (ok, out, _) = scene.agent(&["remove", "codex"], true);
    assert!(ok && out.contains("ran: codex mcp remove kition"), "{out}");
    let (ok, out, _) = scene.agent(&["remove", "codex"], true);
    assert!(!ok && out.contains("no server named kition"), "the agent's refusal is passed on: {out}");

    let (ok, _, err) = scene.agent(&["add", "claude"], false);
    assert!(!ok && err.contains("Claude Code is not on the PATH"), "{err}");
    let (ok, out, _) = scene.agent(&["list"], false);
    assert!(ok && out.contains("Claude Code: not here") && out.contains("Codex: not here"), "{out}");
}

#[test]
fn registers_with_cursor_by_merging_its_mcp_json() {
    let scene = Scene::new();
    let project = scene.project.display().to_string();
    let kition = kition_path();
    let file = scene.project.join(".cursor/mcp.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, r#"{ "mcpServers": { "other": { "command": "other-server", "args": ["--x"] } }, "theme": "kept" }"#).unwrap();

    let (ok, out, err) = scene.agent(&["add", "cursor", "--scope", "project"], false);
    assert!(ok && out.contains(&format!("wrote {}", file.display())), "{out}{err}");
    let config = read(&file);
    assert_eq!(config["theme"], "kept");
    assert_eq!(config["mcpServers"]["other"], json!({ "command": "other-server", "args": ["--x"] }));
    assert_eq!(config["mcpServers"]["kition"], json!({ "command": kition, "args": ["mcp", "--workspace", project] }));
    let left: Vec<_> = std::fs::read_dir(file.parent().unwrap()).unwrap().flatten().map(|entry| entry.file_name()).collect();
    assert_eq!(left.len(), 1, "written through a temporary file and a rename: {left:?}");

    let (ok, _, err) = scene.agent(&["add", "cursor", "--scope", "user"], false);
    assert!(ok, "{err}");
    let user = read(&scene.person.join(".cursor/mcp.json"));
    assert_eq!(user["mcpServers"]["kition"]["args"], json!(["mcp", "--workspace", "${workspaceFolder}"]));

    let (ok, out, _) = scene.agent(&["list"], false);
    assert!(ok && out.matches("Cursor:").count() == 2, "{out}");

    let (ok, out, _) = scene.agent(&["remove", "cursor"], false);
    assert!(ok && out.matches("removed mcpServers.kition").count() == 2, "{out}");
    let config = read(&file);
    assert!(config["mcpServers"].get("kition").is_none() && config["mcpServers"]["other"]["command"] == "other-server", "{config}");
    let (ok, _, err) = scene.agent(&["remove", "cursor"], false);
    assert!(!ok && err.contains("not registered with Cursor"), "{err}");

    std::fs::write(&file, "{ not json").unwrap();
    let (ok, _, err) = scene.agent(&["add", "cursor"], false);
    assert!(
        !ok && err.contains("is not JSON") && std::fs::read_to_string(&file).unwrap() == "{ not json",
        "a file it cannot read is left alone: {err}"
    );

    let (ok, _, err) = scene.agent(&["add", "cursor", "--workspace", "/no/such/folder"], false);
    assert!(!ok && err.contains("no such folder"), "{err}");
    let (ok, _, err) = scene.agent(&["add", "vim"], false);
    assert!(!ok && err.contains("claude, codex and cursor"), "{err}");
}

/// Started by the npm package, kition registers what will still start it next week:
/// `npx -y @kition/cli` (npx runs it from npm's cache, which npm may clear) or npm's global `kition`
/// command (not the executable inside node_modules). A `KITION_LAUNCHER` naming another executable
/// is not taken.
#[test]
fn registers_the_npm_command_that_started_it() {
    let scene = Scene::new();
    let project = scene.project.display().to_string();
    let kition = kition_path();
    let npx = json!({ "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": kition });

    let (ok, out, err) = scene.agent_launched(&["add", "claude"], true, Some(&npx));
    assert!(ok, "{out}{err}");
    assert_eq!(scene.logged(), vec![format!("{project}|mcp add -s local kition -- npx -y @kition/cli mcp --workspace {project}")]);
    let (ok, out, err) = scene.agent_launched(&["add", "codex"], true, Some(&npx));
    assert!(ok, "{out}{err}");
    assert!(scene.logged()[1].ends_with("|mcp add kition -- npx -y @kition/cli mcp"), "{:?}", scene.logged());
    let (ok, out, err) = scene.agent_launched(&["add", "cursor", "--scope", "project"], false, Some(&npx));
    assert!(ok, "{out}{err}");
    let file = scene.project.join(".cursor/mcp.json");
    assert_eq!(read(&file)["mcpServers"]["kition"], json!({ "command": "npx", "args": ["-y", "@kition/cli", "mcp", "--workspace", project] }));

    // npm install -g: <prefix>/bin/kition, npm's link to the launcher.
    let shim = scene.root.join("npm/bin/kition").display().to_string();
    let global = json!({ "via": "npm", "command": [shim], "executable": kition });
    let (ok, out, err) = scene.agent_launched(&["add", "cursor", "--scope", "project"], false, Some(&global));
    assert!(ok, "{out}{err}");
    assert_eq!(read(&file)["mcpServers"]["kition"], json!({ "command": shim, "args": ["mcp", "--workspace", project] }));
    let (ok, out, err) = scene.agent_launched(&["add", "claude", "--scope", "user"], true, Some(&global));
    assert!(ok, "{out}{err}");
    assert!(scene.logged()[2].ends_with(&format!("|mcp add -s user kition -- {shim} mcp")), "{:?}", scene.logged());

    // A KITION_LAUNCHER inherited from another kition (another executable) is not this one's.
    let other = json!({ "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": scene.root.join("other/kition") });
    let (ok, out, err) = scene.agent_launched(&["add", "cursor", "--scope", "project"], false, Some(&other));
    assert!(ok, "{out}{err}");
    assert_eq!(read(&file)["mcpServers"]["kition"]["command"], json!(kition));
}

/// A registration can say which app it is for, before anything else the server is given: Kition Desktop
/// writes such a line for each app a person has.
#[test]
fn a_registration_names_the_app_it_is_for() {
    let scene = Scene::new();
    let project = scene.project.display().to_string();
    let kition = kition_path();

    for (agent, starts) in [("claude", "mcp add -s user kition"), ("codex", "mcp add kition")] {
        let (ok, out, err) = scene.agent(&["add", agent, "--scope", "user", "--app", agent], true);
        assert!(ok, "{out}{err}");
        assert_eq!(scene.logged().last().unwrap(), &format!("{project}|{starts} -- {kition} mcp --app {agent}"));
        assert!(out.contains(&format!("ran: {agent} {starts} -- {kition} mcp --app {agent}")), "{out}");
    }
    let (ok, out, err) = scene.agent(&["add", "cursor", "--scope", "user", "--app", "cursor"], false);
    assert!(ok, "{out}{err}");
    let user = read(&scene.person.join(".cursor/mcp.json"));
    assert_eq!(user["mcpServers"]["kition"], json!({ "command": kition, "args": ["mcp", "--app", "cursor", "--workspace", "${workspaceFolder}"] }));

    for app in ["../cursor", "Cursor", "a b", "--scope"] {
        let (ok, _, err) = scene.agent(&["add", "cursor", "--app", app], false);
        assert!(!ok && err.contains("--app is lowercase letters and digits"), "{app}: {err}");
    }
    let (ok, _, err) = scene.agent(&["remove", "cursor", "--app", "cursor"], false);
    assert!(!ok && err.contains("unknown option --app"), "{err}");
}

/// The name is the one given and not the agent's, for each agent, and the command each is told to run
/// is one that `kition` takes: it serves until its input ends.
#[test]
fn every_agent_is_told_the_app_that_was_named_and_can_start_it() {
    let scene = Scene::new();
    for (agent, scope) in [("claude", "user"), ("codex", "user"), ("claude", "project")] {
        let (ok, out, err) = scene.agent(&["add", agent, "--scope", scope, "--app", "studio"], true);
        assert!(ok, "{out}{err}");
        let line = scene.logged().last().unwrap().clone();
        let words: Vec<&str> = line.split_once(" -- ").unwrap().1.split(' ').collect();
        assert_eq!(words[..4], [kition_path().as_str(), "mcp", "--app", "studio"], "{agent}: {line}");
        let mut command = std::process::Command::new(words[0]);
        command.args(&words[1..]).current_dir(&scene.project).env("KITION_HOME", scene.root.join("home"));
        isolate(&mut command, &scene.root.join("home"));
        let (ok, out, err) = run(command.env("KITION_INDEX", scene.root.join("no-index.json")));
        assert!(ok, "{agent}: {out}{err}");
    }
}

/// The kition that Kition Desktop put in the home is in a folder of its version, which goes when another version
/// comes: an agent is given the path beside those folders, which starts whichever is there.
#[test]
fn registers_the_path_that_outlives_the_version_the_desktop_app_brought() {
    let scene = Scene::new();
    let bin = scene.root.join("home/desktop/bin");
    // The version the program states, which is what the path is asked for before it is registered.
    let version = env!("CARGO_PKG_VERSION");
    let program = bin.join(version).join("kition");
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    let built = env!("CARGO_BIN_EXE_kition");
    std::fs::hard_link(built, &program).or_else(|_| std::fs::copy(built, &program).map(|_| ())).unwrap();
    std::fs::write(bin.join("current"), version).unwrap();
    let entry = bin.join("kition");
    std::os::unix::fs::symlink(format!("{version}/kition"), &entry).unwrap();
    let file = scene.person.join(".cursor/mcp.json");

    for started in [&program, &entry] {
        let _ = std::fs::remove_file(&file);
        let mut command = std::process::Command::new(started);
        command.env("KITION_HOME", scene.root.join("home")).env_remove("KITION_LAUNCHER");
        isolate(&mut command, &scene.root.join("home"));
        let (ok, out, err) = scene.agent_of(command, &["add", "cursor", "--scope", "user"], false);
        assert!(ok, "{out}{err}");
        assert_eq!(read(&file)["mcpServers"]["kition"]["command"], json!(entry), "started as {}", started.display());
    }
}

/// The words of a registration that starts an older kition, for an app and a folder that a person chose.
const OLD: [&str; 6] = ["/old/bin/kition", "mcp", "--app", "studio", "--workspace", "/elsewhere"];

#[test]
fn a_registration_that_is_renewed_keeps_its_app_and_folder() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    for (agent, scope) in [("claude", vec!["-s", "local"]), ("codex", vec![])] {
        scene.has(agent, &scope, &OLD);
        let (ok, out, err) = scene.agent(&["add", agent], true);
        assert!(ok, "{out}{err}");
        assert_eq!(scene.saved(agent).unwrap(), [&[kition.as_str()][..], &OLD[1..]].concat(), "{agent}");

        let ran = scene.logged().len();
        let (ok, out, err) = scene.agent(&["add", agent], true);
        assert!(ok && out.contains(&format!("has it already: {kition} mcp --app studio --workspace /elsewhere")), "{out}{err}");
        assert_eq!(scene.logged().len(), ran, "{agent} was told nothing");

        // Named, they are those of now.
        let (ok, out, err) = scene.agent(&["add", agent, "--app", agent, "--workspace", &project], true);
        assert!(ok, "{out}{err}");
        assert_eq!(scene.saved(agent).unwrap(), [kition.as_str(), "mcp", "--app", agent, "--workspace", &project], "{agent}");
    }
}

/// Claude Code takes no name that is there, so the old entry goes first. Whatever it refuses, there is one
/// afterwards, or the error has the command that puts it there.
#[test]
fn an_entry_that_could_not_be_renewed_is_put_back() {
    let scene = Scene::new();
    for (refuses, said) in [
        ("add\n", "Claude Code did not take the new registration. The one that was there is back"),
        ("remove\n", "Claude Code did not take the old registration away. There still is one"),
    ] {
        let _ = std::fs::remove_dir_all(scene.stubs.join("claude.d"));
        scene.has("claude", &["-s", "local"], &OLD);
        std::fs::write(scene.stubs.join("claude.d/refuses"), refuses).unwrap();
        let (ok, out, err) = scene.agent(&["add", "claude"], true);
        assert!(!ok && err.contains(said), "{out}{err}");
        assert_eq!(scene.saved("claude").unwrap(), OLD, "{refuses}");
    }

    std::fs::write(scene.stubs.join("claude.d/refuses"), "add\nadd\n").unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(!ok && scene.saved("claude").is_none(), "{out}{err}");
    let (_, command) = err.split_once("could not be put back. This does it: ").unwrap_or_else(|| panic!("{out}{err}"));
    let mut shell = std::process::Command::new("/bin/sh");
    let (ok, out, err) = run(scene.around(shell.args(["-c", command]), true));
    assert!(ok, "{command}: {out}{err}");
    assert_eq!(scene.saved("claude").unwrap(), OLD);
}

/// What was taken out for the new entry is not lost when `kition` is stopped before Claude Code has that: it is
/// kept beside Claude Code's file, and the next `kition agent add` for the same folder goes on from it. Nobody
/// else gets it, and nothing comes back that was not asked for.
#[test]
fn an_entry_that_was_taken_out_when_kition_was_stopped_is_kept() {
    let mut scene = Scene::new();
    let (first, own) = (scene.project.clone(), kition_path());
    let kept = |scene: &Scene| -> Vec<PathBuf> {
        let files = std::fs::read_dir(&scene.person).unwrap().map(|file| file.unwrap().path());
        files.filter(|file| file.file_name().unwrap().to_string_lossy().starts_with(".claude.json.kition-")).collect()
    };
    // The stand-in never comes to `add`; kition is killed there.
    let slow = STUB.replacen("did=\"$2\"\n", "did=\"$2\"\n[ \"$did\" != add ] || exec sleep 20\n", 1);
    assert_ne!(slow, STUB);
    let stub = scene.stubs.join("claude");
    let stop = |scene: &Scene| {
        let _ = std::fs::remove_dir_all(scene.stubs.join("claude.d"));
        scene.has("claude", &["-s", "local"], &OLD);
        std::fs::write(&stub, &slow).unwrap();
        let mut command = kition(&scene.root.join("home"));
        let mut stopped = scene.around(command.args(["agent", "add", "claude"]), true).spawn().unwrap();
        let start = std::time::Instant::now();
        while scene.logged().len() < 2 {
            assert!(start.elapsed() < std::time::Duration::from_secs(60), "it did not begin");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        stopped.kill().unwrap();
        stopped.wait().unwrap();
        std::fs::write(&stub, STUB).unwrap();
        assert!(scene.saved("claude").is_none());
        let [file] = kept(scene).try_into().unwrap();
        assert_eq!(words(&read(&file)["server"]).unwrap(), OLD);
        file
    };

    // Another scope and another folder have nothing to do with it.
    let file = stop(&scene);
    let (ok, out, err) = scene.agent(&["add", "claude", "--scope", "user"], true);
    assert!(ok && scene.logged().last().unwrap().ends_with(&format!("|mcp add -s user kition -- {own} mcp")), "{out}{err}");
    scene.project = scene.root.join("other");
    std::fs::create_dir(&scene.project).unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok, "{out}{err}");
    assert_eq!(scene.saved("claude").unwrap(), [own.as_str(), "mcp", "--workspace", scene.project.to_str().unwrap()]);
    assert!(file.is_file());
    std::fs::remove_file(scene.stubs.join("claude.d/local")).unwrap();

    // Claude Code does not take it: it stays kept. Then it does, with the app and folder that were there.
    scene.project.clone_from(&first);
    std::fs::write(scene.stubs.join("claude.d/refuses"), "add\n").unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(!ok && file.is_file(), "{out}{err}");
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok && out.contains("being renewed when kition was stopped"), "{out}{err}");
    assert_eq!(scene.saved("claude").unwrap(), [&[own.as_str()][..], &OLD[1..]].concat());
    assert!(kept(&scene).is_empty());

    // Who removes it does not want it back.
    stop(&scene);
    let (ok, out, err) = scene.agent(&["remove", "claude", "--scope", "project"], true);
    assert!(ok && out.contains("forgot the registration") && kept(&scene).is_empty(), "{out}{err}");
    let (ok, out, err) = scene.agent(&["remove", "claude", "--scope", "project"], true);
    assert!(!ok && err.contains("not registered"), "{out}{err}");

    // What kition did not write there is somebody's, and nothing is taken out that could not be kept.
    let file = stop(&scene);
    let noted = std::fs::read_to_string(&file).unwrap().replacen('{', "{\"note\": \"mine\", ", 1);
    scene.has("claude", &["-s", "local"], &OLD);
    for mine in ["", "{}", noted.as_str()] {
        std::fs::write(&file, mine).unwrap();
        let (ok, out, err) = scene.agent(&["add", "claude"], true);
        assert!(!ok && err.contains("is where `kition agent add` keeps a registration, and is not one"), "{out}{err}");
        assert_eq!((std::fs::read_to_string(&file).unwrap().as_str(), scene.saved("claude").unwrap()), (mine, OLD.map(str::to_owned).to_vec()));
    }
}

/// Claude Code keeps an entry of its local scope under the folder of the repository. One that serves another
/// folder of it is not this folder's.
#[test]
fn an_entry_of_the_repository_is_renewed_only_where_it_belongs() {
    let mut scene = Scene::new();
    std::fs::create_dir(scene.root.join(".git")).unwrap();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    let kept = |scene: &Scene| words(&read(&scene.file("claude"))["projects"][scene.root.to_str().unwrap()]["mcpServers"]["kition"]);

    scene.has("claude", &["-s", "local"], &OLD);
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(!ok && err.contains(&format!("a folder that this one is in (projects[\"{}\"]", scene.root.display())), "{out}{err}");
    let (ok, out, err) = scene.agent(&["remove", "claude"], true);
    assert!(!ok && err.contains("is for that folder: it stays"), "{out}{err}");
    assert_eq!(kept(&scene).unwrap(), OLD);

    scene.project.clone_from(&scene.root);
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok, "{out}{err}");
    assert_eq!(kept(&scene).unwrap(), [&[kition.as_str()][..], &OLD[1..]].concat());

    // One that `kition agent add` wrote for the folder is found there again.
    scene.project.push("project");
    std::fs::remove_dir_all(scene.stubs.join("claude.d")).unwrap();
    scene.has("claude", &["-s", "local"], &["/old/bin/kition", "mcp", "--workspace", &project]);
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok, "{out}{err}");
    assert_eq!(kept(&scene).unwrap(), [kition.as_str(), "mcp", "--workspace", &project]);
    let (ok, out, err) = scene.agent(&["remove", "claude"], true);
    assert!(ok && kept(&scene).is_none(), "{out}{err}");
}

/// What a person set in an entry could be told to Claude Code's and Codex's command only on a command line,
/// which every program on the machine can read, and not all of it: the entry stays, and what to set by hand
/// is said without it.
#[test]
fn an_entry_with_something_of_the_persons_stays_as_it_is() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    let refused = |agent: &str, is: &str, text: &str, named: &str| {
        scene.write(agent, text);
        let (ok, out, err) = scene.agent(&["add", agent, "--app", "studio"], true);
        let said = format!("{out}{err}");
        assert!(!ok && err.contains(&format!("has settings of yours ({named}), so it stays as it is")), "{said}");
        let more = if named.contains("--") { ", then the arguments you added" } else { "" };
        let by_hand = format!("\n  command{is}\"{kition}\"\n  args{is}[\"mcp\",\"--app\",\"studio\",\"--workspace\",\"/w\"]{more}\n");
        assert!(err.ends_with(&by_hand) && !said.contains("s3cret"), "{said}");
        assert_eq!(scene.logged(), [""; 0], "{agent} was told nothing");
        assert_eq!(std::fs::read_to_string(scene.file(agent)).unwrap(), text);
    };

    let secret = ["--index", "https://me:s3cret@example.test/index.json"];
    for (more, args, named) in [
        (json!({ "env": { "TOKEN": "s3cret" } }), vec![], "env TOKEN"),
        (json!({ "headers": { "Authorization": "s3cret" } }), vec![], "headers"),
        (json!({}), secret.to_vec(), "--index"),
        (json!({ "env": { "A": "s3cret", "B": "" }, "timeout": 5 }), secret.to_vec(), "env A B, timeout, --index"),
    ] {
        let args = [vec!["mcp", "--workspace", "/w"], args].concat();
        let mut entry = json!({ "type": "stdio", "command": "/old/bin/kition", "args": args, "env": {} });
        entry.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let text = json!({ "projects": { (project.clone()): { "mcpServers": { "kition": entry } } } }).to_string();
        refused("claude", ": ", &text, named);
    }

    let entry = "[mcp_servers.kition]\ncommand = \"/old/bin/kition\"\nargs = [\"mcp\", \"--workspace\", \"/w\"]\n";
    for (text, named) in [
        // The two that Codex's own `mcp get` does not tell from none.
        (format!("{entry}enabled = false\n"), "enabled"),
        (format!("{entry}enabled_tools = []\n"), "enabled_tools"),
        (format!("{entry}startup_timeout_sec = 30 # slow\n\n[mcp_servers.kition.env]\nTOKEN = \"s3cret\"\n"), "env TOKEN, startup_timeout_sec"),
        (format!("{}env = {{ TOKEN = \"s3cret\" }}\n", entry.replace("kition]", "\"\\u006bition\"]")), "env TOKEN"),
        (entry.replace("\"/w\"", "\"/w\", \"--index\", \"https://me:s3cret@example.test\""), "--index"),
    ] {
        refused("codex", " = ", &format!("model = \"some\"\n{text}"), named);
    }
}

/// Cursor's file is edited here, and only the command and arguments of the server `kition` in it: all else
/// stays as it is written, and who may read the file too.
#[test]
fn cursors_file_keeps_all_else_as_it_is_written() {
    use std::os::unix::fs::PermissionsExt;
    let scene = Scene::new();
    let kition = kition_path();
    let file = scene.file("cursor");
    let real = scene.root.join("dotfiles/cursor.json");
    std::fs::create_dir_all(real.parent().unwrap()).unwrap();
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&real, &file).unwrap();
    let mode = |mode: u32| std::fs::set_permissions(&real, std::fs::Permissions::from_mode(mode)).unwrap();
    let cursor = |command: &str| {
        let (ok, out, err) = scene.agent(&[command, "cursor", "--scope", "user"], false);
        assert!(!format!("{out}{err}").contains("s3cret"), "{out}{err}");
        assert!(file.is_symlink());
        (ok, format!("{out}{err}"), std::fs::read_to_string(&real).unwrap())
    };

    let last = "\"alpha\": { \"command\": \"a\", \"args\": [ ] }";
    let text = format!(
        "{{\n  \"theme\": \"z\",\n  \"mcpServers\": {{\n    \"zeta\": {{ \"url\": \"https://example.test/?key=s3cret\" }},\n    {last}\n  }},\n  \"b\": 1.0\n}}\n"
    );
    std::fs::write(&real, &text).unwrap();
    mode(0o600);
    let args = "[\"mcp\",\"--workspace\",\"${workspaceFolder}\"]";
    let added = format!("{last},\n    \"kition\": {{\n      \"command\": \"{kition}\",\n      \"args\": {args}\n    }}");
    let (ok, said, now) = cursor("add");
    assert!(ok, "{said}");
    assert_eq!(now, text.replace(last, &added));
    assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
    let (ok, said, now) = cursor("remove");
    assert!(ok, "{said}");
    assert_eq!(now, text);

    let set = r#""env":{"TOKEN":"s3cret"},"args":["mcp","--workspace","/w","--index","https://me:s3cret@example.test"],"disabled":false"#;
    let text = format!(r#"{{"mcpServers":{{"kition":{{{set},"command":"/old/bin/kition"}},"a":{{}}}}}}"#);
    std::fs::write(&real, &text).unwrap();
    let (ok, said, now) = cursor("add");
    assert!(ok && said.contains(&format!("starts {kition} mcp --workspace /w, with what you set: disabled, env TOKEN, --index")), "{said}");
    assert_eq!(now, text.replace("/old/bin/kition", &kition));
    let (ok, said, again) = cursor("add");
    assert!(ok && said.contains("Cursor has it already") && again == now, "{said}");

    // One that a person took away the right to write to is not replaced by another file.
    std::fs::write(&real, &text).unwrap();
    mode(0o400);
    let (ok, said, now) = cursor("add");
    assert!(!ok && said.contains("is not to be written to") && now == text, "{said}");
}

/// A server that a person named `kition` and that is not `kition mcp` is neither replaced nor taken away, in
/// whichever scope it is, and is spoken of by its program's name alone.
#[test]
fn a_server_that_is_not_kitions_stays_as_it_is() {
    let scene = Scene::new();
    let theirs = ["/opt/s3cret/sh", "-c", "exec kition mcp --key s3cret"];
    let json = json!({ "mcpServers": { "kition": { "command": theirs[0], "args": theirs[1..], "env": { "TOKEN": "s3cret" } } } }).to_string();
    let toml = format!("[mcp_servers.kition]\ncommand = \"{}\"\nargs = [\"{}\", \"{}\"]\n", theirs[0], theirs[1], theirs[2]);
    for (agent, text) in [("claude", &json), ("codex", &toml), ("cursor", &json)] {
        scene.write(agent, text);
        let (ok, out, err) = scene.agent(&["add", agent, "--scope", "user"], true);
        assert!(!ok && err.contains("`kition agent add` did not write (it starts sh; ") && err.contains("It stays as it is"), "{out}{err}");
        assert!(!format!("{out}{err}").contains("s3cret"), "{out}{err}");
        let (ok, out, err) = scene.agent(&["remove", agent], true);
        assert!(!ok && err.contains("is not one that `kition agent add` wrote (it starts sh): it stays"), "{out}{err}");
        assert!(!format!("{out}{err}").contains("s3cret"), "{out}{err}");
        assert_eq!(std::fs::read_to_string(scene.file(agent)).unwrap(), *text);
    }
    assert_eq!(scene.logged(), [""; 0], "neither was told anything");
    let (ok, out, err) = scene.agent(&["list"], true);
    assert!(ok && out.matches("a server named kition that is not kition's (it starts sh)").count() == 3, "{out}{err}");
    assert!(!out.contains("s3cret"), "{out}");

    // Kition's goes, and theirs in the other scope is left and named.
    std::fs::remove_file(scene.file("claude")).unwrap();
    scene.has("claude", &["-s", "user"], &theirs);
    for agent in ["claude", "cursor"] {
        let (ok, out, err) = scene.agent(&["add", agent, "--scope", "project"], true);
        assert!(ok, "{out}{err}");
        let before = read(&scene.file(agent))["mcpServers"].clone();
        let (ok, out, err) = scene.agent(&["remove", agent], true);
        assert!(ok && err.contains("is not one that `kition agent add` wrote (it starts sh): it stays"), "{out}{err}");
        assert_eq!(read(&scene.file(agent))["mcpServers"], before);
    }
    assert!(scene.saved("claude").is_none());
    assert_eq!(read(&scene.project.join(".cursor/mcp.json")), json!({ "mcpServers": {} }));

    // The one that all who have the folder share is for them to take away.
    let shared = scene.project.join(".mcp.json");
    std::fs::write(&shared, json!({ "mcpServers": { "kition": { "command": "kition", "args": ["mcp"] } } }).to_string()).unwrap();
    let (ok, out, err) = scene.agent(&["remove", "claude", "--scope", "project"], true);
    assert!(!ok && err.contains(&format!("{} is there for all who have the folder: it stays", shared.display())), "{out}{err}");
}

/// A file that cannot be read is not one without a server `kition`: nothing is written, and nothing of it is
/// said.
#[test]
fn a_file_that_cannot_be_read_is_not_taken_for_an_empty_one() {
    let scene = Scene::new();
    let refused = |agent: &str, why: &str| {
        for command in ["add", "remove"] {
            let (ok, out, err) = scene.agent(&[command, agent, "--scope", "user"], true);
            assert!(!ok && err.contains(why) && !format!("{out}{err}").contains("s3cret"), "{command} {agent}: {out}{err}");
        }
        let (ok, out, _) = scene.agent(&["list"], true);
        assert!(ok && out.contains(why) && !out.contains("s3cret"), "{out}");
        assert_eq!(scene.logged(), [""; 0], "{agent} was told nothing");
    };
    for (agent, text, why) in [
        ("claude", "{ \"mcpServers\": { \"kition\": { \"command\": \"s3cret }", "is not JSON"),
        ("claude", "[]", "is not a JSON object"),
        ("codex", "[mcp_servers.kition]\ncommand = \"kition\"\ntoken = s3cret\n", "is not TOML (line 3)"),
        ("codex", "mcp_servers = 1\n", "its mcp_servers is not a table"),
        ("cursor", "{ \"mcpServers\": [\"s3cret\"] }", "is not a JSON object"),
    ] {
        scene.write(agent, text);
        refused(agent, why);
        assert_eq!(std::fs::read_to_string(scene.file(agent)).unwrap(), text);
        // Not a file at all.
        std::fs::remove_file(scene.file(agent)).unwrap();
        std::fs::create_dir(scene.file(agent)).unwrap();
        refused(agent, "it is not a plain file");
        std::fs::remove_dir(scene.file(agent)).unwrap();
    }

    // Claude Code says there is one, and its file does not say what it is.
    scene.has("claude", &["-s", "user"], &OLD);
    std::fs::remove_file(scene.file("claude")).unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude", "--scope", "user"], true);
    assert!(!ok && err.contains("does not say what it is, so it stays as it is"), "{out}{err}");
    assert_eq!(scene.logged().len(), 1, "{:?}", scene.logged());
}

/// Two `kition agent` do not read what one agent keeps at once, for the second would write over what the
/// first did: it waits, and starts none of the agent's commands meanwhile.
#[test]
fn two_at_one_agent_take_turns() {
    let scene = Scene::new();
    let locks = scene.root.join("home/locks");
    std::fs::create_dir_all(&locks).unwrap();
    let other = std::fs::File::create(locks.join("app-codex.lock")).unwrap();
    other.lock().unwrap();
    let mut command = kition(&scene.root.join("home"));
    let command = command.args(["agent", "add", "codex"]).stderr(std::process::Stdio::piped());
    let mut waiting = scene.around(command, true).spawn().unwrap();
    // Another agent's is not held up by it.
    let (ok, out, err) = scene.agent(&["add", "cursor", "--scope", "user"], true);
    assert!(ok, "{out}{err}");
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert_eq!((waiting.try_wait().unwrap(), scene.logged()), (None, Vec::new()), "it waits");
    drop(other);
    let ended = waiting.wait_with_output().unwrap();
    assert!(ended.status.success());
    let said = String::from_utf8_lossy(&ended.stderr);
    assert_eq!(said.matches("another kition is changing what Codex has registered: waiting for it").count(), 1, "{said}");
    assert_eq!(scene.logged().len(), 1, "{:?}", scene.logged());
}

/// Two with Kition homes of their own change the same files of an agent: they take turns as well.
#[test]
fn two_with_other_homes_take_turns_at_one_agent() {
    let scene = Scene::new();
    // Holds its turn until it is let go.
    let go = scene.root.join("go");
    let slow = format!("#!/bin/sh\necho began >> \"$STUB_LOG\"\nwhile [ ! -e '{}' ]; do sleep 0.05; done\n", go.display());
    std::fs::write(scene.stubs.join("codex"), slow).unwrap();
    let start = |home: &str| {
        let mut command = kition(&scene.root.join(home));
        let command = command.args(["agent", "add", "codex"]).stderr(std::process::Stdio::piped());
        scene.around(command, true).spawn().unwrap()
    };
    let mut first = start("home");
    let began = std::time::Instant::now();
    while scene.logged().is_empty() {
        assert!(began.elapsed() < std::time::Duration::from_secs(60), "it did not begin");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let mut second = start("another home");
    // It says so before it waits.
    let mut said = String::new();
    std::io::BufRead::read_line(&mut std::io::BufReader::new(second.stderr.take().unwrap()), &mut said).unwrap();
    let waits = (second.try_wait().unwrap(), scene.logged().len());
    std::fs::write(&go, "").unwrap();
    assert!(said.contains("another kition is changing what Codex has registered"), "{said}");
    assert_eq!(waits, (None, 1), "it waits");
    assert!(first.wait().unwrap().success() && second.wait().unwrap().success());
    assert_eq!(scene.logged().len(), 2);
}

/// Ctrl+C ends the agent's command too, which is apart from the terminal: it registers nothing afterwards.
#[test]
fn what_a_person_stops_registers_nothing() {
    use std::os::unix::fs::PermissionsExt;
    let scene = Scene::new();
    // One that takes its time, and says when it began and that it went on.
    let stub = "#!/bin/sh\necho began >> \"$STUB_LOG\"\nsleep 3\necho went on >> \"$STUB_LOG\"\n";
    std::fs::write(scene.stubs.join("codex"), stub).unwrap();
    std::fs::set_permissions(scene.stubs.join("codex"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut command = kition(&scene.root.join("home"));
    let mut stopped = scene.around(command.args(["agent", "add", "codex"]), true).spawn().unwrap();
    let start = std::time::Instant::now();
    while scene.logged().is_empty() {
        assert!(start.elapsed() < std::time::Duration::from_secs(60), "it did not begin");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let pid = stopped.id().to_string();
    assert!(std::process::Command::new("kill").args(["-INT", &pid]).status().unwrap().success());
    assert_eq!(stopped.wait().unwrap().code(), Some(130));
    std::thread::sleep(std::time::Duration::from_secs(4));
    assert_eq!(scene.logged(), ["began"]);
}

/// `kition agent list` and `kition doctor` say what a person set by name, from the agents' files alone.
#[test]
fn what_a_person_set_is_listed_by_name() {
    let scene = Scene::new();
    let entry = json!({ "command": "/k/kition", "args": ["mcp", "--index", "https://me:s3cret@example.test"], "env": { "TOKEN": "s3cret" } });
    let json = json!({ "mcpServers": { "kition": entry } }).to_string();
    let toml = "[mcp_servers.kition]\ncommand = \"/k/kition\"\nargs = [\"mcp\", \"--index\", \"s3cret\"]\nenv = { TOKEN = \"s3cret\" }\n";
    for (agent, text) in [("claude", json.as_str()), ("codex", toml), ("cursor", json.as_str())] {
        scene.write(agent, text);
    }
    let (ok, list, err) = scene.agent(&["list"], true);
    assert!(ok, "{err}");
    let mut command = kition(&scene.root.join("home"));
    let (_, doctor, more) = run(scene.around(command.arg("doctor").env("KITION_INDEX", scene.root.join("no-index.json")), true));
    for said in [&list, &doctor] {
        assert_eq!(said.matches("/k/kition mcp, with what you set: env TOKEN, --index").count(), 3, "{said}");
    }
    assert!(!format!("{list}{err}{doctor}{more}").contains("s3cret"), "{list}{err}{doctor}{more}");
    assert_eq!(scene.logged(), [""; 0], "their commands were not asked");
}
