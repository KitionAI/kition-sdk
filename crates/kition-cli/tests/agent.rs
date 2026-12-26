//! `kition agent add/remove/list` against stand-ins for `claude` and `codex` (shell scripts that
//! log how they were run) and a home folder of the test's own: nothing reaches the person's real
//! agent configuration. Cursor's `mcp.json` is merged, keeping what else it holds.
#![cfg(unix)]

mod support;

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use support::{isolate, kition, run};

/// A stand-in for an agent's command: it logs `<folder>|<arguments>` to `$STUB_LOG`, keeps
/// `kition` registered between `mcp add` and `mcp remove`, and answers `mcp get` as Codex does.
const STUB: &str = r#"#!/bin/sh
echo "$(pwd -P)|$*" >> "$STUB_LOG"
marker="$(dirname "$0")/registered-$(basename "$0")"
case "$1 $2" in
  "mcp add") touch "$marker" ;;
  "mcp remove") [ -f "$marker" ] || { echo "no server named kition" >&2; exit 1; }; rm -f "$marker" ;;
  "mcp get") [ -f "$marker" ] || exit 1; echo '{"name":"kition","transport":{"type":"stdio","command":"/k/kition","args":["mcp"]}}' ;;
esac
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
        let path = if with_agents { format!("{}:/usr/bin:/bin", self.stubs.display()) } else { "/usr/bin:/bin".to_owned() };
        command.arg("agent").args(args).current_dir(&self.project).env("PATH", path).env("HOME", &self.person).env("STUB_LOG", &self.log);
        // Where a person has Claude Code and Codex keep their files instead.
        command.env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME");
        run(&mut command)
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
    assert!(ok && out.contains("Claude Code:") && out.contains("Codex: /k/kition mcp"), "{out}");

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

/// Claude Code as far as a registration goes: `mcp add` takes no name that is there, and its next one after
/// the file `refuses` was made takes none at all.
const CLAUDE: &str = r#"#!/bin/sh
echo "$*" >> "$STUB_LOG"
here="$(dirname "$0")"
case "$1 $2" in
  "mcp add"|"mcp add-json")
    if [ -f "$here/has" ]; then echo "MCP server kition already exists in this config" >&2; exit 1; fi
    if [ -f "$here/refuses" ]; then rm "$here/refuses"; echo "not now" >&2; exit 1; fi
    touch "$here/has" ;;
  "mcp remove") rm "$here/has" ;;
esac
"#;

/// Codex: `mcp get` answers what is in `codex.json` beside it.
const CODEX: &str = r#"#!/bin/sh
echo "$*" >> "$STUB_LOG"
if [ "$1 $2" = "mcp get" ]; then cat "$(dirname "$0")/codex.json"; fi
"#;

/// The entry of an older `kition`, as the person changed it.
fn changed(scene: &Scene) -> Value {
    let args = json!(["mcp", "--app", "studio", "--workspace", scene.project, "--guard", "epoch"]);
    json!({ "type": "stdio", "command": "/old/bin/kition", "args": args, "env": { "TOKEN": "s3cret" } })
}

#[test]
fn a_registration_that_is_renewed_keeps_what_the_person_set() {
    let scene = Scene::new();
    let (project, kition) = (scene.project.display().to_string(), kition_path());
    let renewed = json!(["mcp", "--app", "studio", "--workspace", project, "--guard", "epoch"]);
    let kept = "kept what you had set there: env TOKEN; --guard epoch";

    let file = scene.project.join(".cursor/mcp.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, json!({ "mcpServers": { "kition": changed(&scene) } }).to_string()).unwrap();
    let (ok, out, err) = scene.agent(&["add", "cursor"], false);
    assert!(ok && out.contains(kept) && !out.contains("s3cret"), "{out}{err}");
    let entry = json!({ "type": "stdio", "command": kition, "args": renewed, "env": { "TOKEN": "s3cret" } });
    assert_eq!(read(&file)["mcpServers"]["kition"], entry);

    std::fs::write(scene.stubs.join("claude"), CLAUDE).unwrap();
    std::fs::write(scene.stubs.join("has"), "").unwrap();
    let servers = json!({ "mcpServers": { "kition": changed(&scene) } });
    // Claude Code has it under the folder of the repository.
    std::fs::write(scene.person.join(".claude.json"), json!({ "projects": { (scene.root.display().to_string()): servers } }).to_string()).unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(ok && out.contains(kept) && !out.contains("s3cret"), "{out}{err}");
    let added = |kition: &str| format!("mcp add --env TOKEN=s3cret -s local kition -- {kition} mcp --app studio --workspace {project} --guard epoch");
    let first = [format!("mcp add -s local kition -- {kition} mcp --workspace {project}"), "mcp remove -s local kition".to_owned()];
    assert_eq!(scene.logged(), [&first[..], &[added(&kition)]].concat());

    // The new one is not taken: the old one is back.
    std::fs::remove_file(&scene.log).unwrap();
    std::fs::write(scene.stubs.join("refuses"), "").unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude"], true);
    assert!(!ok && err.contains("did not take the new registration. The one that was there is back"), "{out}{err}");
    assert!(!format!("{out}{err}").contains("s3cret"), "{out}{err}");
    assert_eq!(scene.logged(), [&first[..], &[added(&kition), added("/old/bin/kition")]].concat());
    assert!(scene.stubs.join("has").is_file());

    std::fs::remove_file(&scene.log).unwrap();
    std::fs::write(scene.stubs.join("codex"), CODEX).unwrap();
    std::fs::create_dir_all(scene.person.join(".codex")).unwrap();
    std::fs::write(scene.person.join(".codex/config.toml"), "[mcp_servers.kition]\ncommand = \"/old/bin/kition\"\n").unwrap();
    let codex = |more: Value| {
        let mut got = json!({ "name": "kition", "enabled": true, "disabled_reason": null, "transport": changed(&scene), "enabled_tools": null });
        got.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        std::fs::write(scene.stubs.join("codex.json"), got.to_string()).unwrap();
        scene.agent(&["add", "codex", "--app", "codex"], true)
    };
    let (ok, out, err) = codex(json!({}));
    assert!(ok && out.contains(kept) && !out.contains("s3cret"), "{out}{err}");
    let added = format!("mcp add --env TOKEN=s3cret kition -- {kition} mcp --app codex --workspace {project} --guard epoch");
    assert_eq!(scene.logged(), ["mcp get kition --json", &added]);

    // `codex mcp add` has no words for a time limit.
    let (ok, out, err) = codex(json!({ "startup_timeout_sec": 30.0 }));
    assert!(!ok && err.contains("would drop (startup_timeout_sec)") && err.contains(&format!("command = \"{kition}\"")), "{out}{err}");
    assert_eq!(scene.logged().len(), 3, "asked, and nothing written: {:?}", scene.logged());
}

/// A server that the person named `kition` and that is not `kition mcp`, and one that cannot be read, is
/// neither replaced nor taken away.
#[test]
fn a_server_that_is_not_kitions_stays_as_it_is() {
    let scene = Scene::new();
    let theirs = json!({ "command": "/bin/sh", "args": ["-c", "exec kition mcp"], "env": { "TOKEN": "s3cret" } });
    let refused = |(ok, out, err): (bool, String, String), remove: &str| {
        assert!(!ok && err.contains("It stays as it is") && err.contains("/bin/sh -c 'exec kition mcp', with env TOKEN"), "{out}{err}");
        assert!(err.contains(remove) && !format!("{out}{err}").contains("s3cret"), "{out}{err}");
    };

    let file = scene.person.join(".cursor/mcp.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let text = json!({ "mcpServers": { "kition": theirs } }).to_string();
    std::fs::write(&file, &text).unwrap();
    refused(scene.agent(&["add", "cursor", "--scope", "user"], false), "mcpServers.kition from");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);

    std::fs::write(scene.stubs.join("claude"), CLAUDE).unwrap();
    std::fs::write(scene.stubs.join("has"), "").unwrap();
    let (ok, out, err) = scene.agent(&["add", "claude", "--scope", "user"], true);
    assert!(!ok && err.contains("could not be read") && err.contains("`claude mcp remove -s user kition`"), "{out}{err}");
    std::fs::write(scene.person.join(".claude.json"), &text).unwrap();
    refused(scene.agent(&["add", "claude", "--scope", "user"], true), "`claude mcp remove -s user kition`");
    assert!(scene.logged().iter().all(|line| line.starts_with("mcp add -s user kition")), "{:?}", scene.logged());

    std::fs::remove_file(&scene.log).unwrap();
    std::fs::write(scene.stubs.join("codex"), CODEX).unwrap();
    std::fs::write(scene.stubs.join("codex.json"), json!({ "name": "kition", "transport": theirs }).to_string()).unwrap();
    std::fs::create_dir_all(scene.person.join(".codex")).unwrap();
    std::fs::write(scene.person.join(".codex/config.toml"), "[mcp_servers.kition]\n").unwrap();
    refused(scene.agent(&["add", "codex"], true), "`codex mcp remove kition`");
    assert_eq!(scene.logged(), ["mcp get kition --json"]);
}
