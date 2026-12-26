//! `kition agent <command>`: registers `kition mcp` as the MCP server named `kition` with an
//! agent, removes it, and lists where it is registered.
//!
//! Claude Code and Codex are asked through their own commands (`claude mcp add`, `codex mcp
//! add`), found on the PATH; Cursor's `mcp.json` is merged here. The agents' programs and the
//! person's home folder come from the environment (`PATH`, `HOME`, `USERPROFILE` on Windows), so
//! tests run against stand-ins and a home of their own.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Output};
use std::time::Duration;

use serde_json::{Map, Value, json};

use kition_cli::home::read_small;
use kition_cli::index::short_name;
use kition_cli::launcher::Started;
use kition_cli::run::within;

use super::entry::{Renewed, Server, add_args, command_line, shown};
use super::{Args, help, shell_quote};

/// The name the server is registered under.
const SERVER: &str = "kition";

/// How long an agent's command is waited for. `claude mcp get` starts the server and waits for its answer.
const ANSWER: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Agent {
    Claude,
    Codex,
    Cursor,
}

pub const AGENTS: [Agent; 3] = [Agent::Claude, Agent::Codex, Agent::Cursor];

impl Agent {
    fn parse(name: &str) -> Option<Self> {
        AGENTS.into_iter().find(|agent| agent.name() == name)
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Cursor => "Cursor",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scope {
    User,
    Project,
}

/// The program `name` on the PATH (with the PATHEXT extensions on Windows).
pub fn find_program(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let extensions: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".to_owned()).split(';').map(str::to_ascii_lowercase).collect()
    } else {
        vec![String::new()]
    };
    std::env::split_paths(&path).find_map(|folder| {
        extensions.iter().map(|extension| folder.join(format!("{name}{extension}"))).find(|candidate| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::metadata(candidate).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            {
                candidate.is_file()
            }
        })
    })
}

/// The person's home folder, where Cursor keeps its user `mcp.json`.
fn person_home() -> Result<PathBuf, String> {
    std::env::home_dir().ok_or_else(|| "cannot tell where your home folder is (HOME)".to_owned())
}

/// Cursor's `mcp.json` for `scope`: `<folder>/.cursor/mcp.json` or `~/.cursor/mcp.json`.
fn cursor_file(scope: Scope, folder: &Path) -> Result<PathBuf, String> {
    Ok(match scope {
        Scope::Project => folder.join(".cursor").join("mcp.json"),
        Scope::User => person_home()?.join(".cursor").join("mcp.json"),
    })
}

/// `kition agent <args>`.
pub fn run(args: &[String]) -> ExitCode {
    let Some(command) = args.first().map(String::as_str) else { return help::print(&["agent"]) };
    if matches!(command, "--help" | "-h" | "help") {
        return help::print(&["agent"]);
    }
    if !matches!(command, "add" | "remove" | "list") {
        return help::unknown(&["agent"], command);
    }
    let path = ["agent", command];
    let rest = &args[1..];
    if super::asks_help(rest) {
        return help::print(&path);
    }
    let valued: &[&'static str] = match command {
        "list" => &["--workspace"],
        "add" => &["--workspace", "--scope", "--app"],
        _ => &["--workspace", "--scope"],
    };
    let args = match Args::parse(rest, &[], valued) {
        Ok(args) => args,
        Err(message) => return help::mistake(&path, message),
    };
    let scope = match args.value("--scope") {
        None => None,
        Some("user") => Some(Scope::User),
        Some("project") => Some(Scope::Project),
        Some(other) => return help::mistake(&path, format!("--scope is user or project, not {other}")),
    };
    let app = args.value("--app");
    if let Some(app) = app.filter(|app| !short_name(app)) {
        return help::mistake(&path, format!("--app is lowercase letters and digits, a letter first, not {app}"));
    }
    let workspace = match args.value("--workspace").map(folder).transpose() {
        Ok(workspace) => workspace,
        Err(message) => return help::mistake(&path, message),
    };
    let here = match std::env::current_dir() {
        Ok(here) => here,
        Err(error) => return fail(format!("cannot read the current folder: {error}")),
    };
    let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
    if command == "list" {
        return match words.as_slice() {
            [] => list(workspace.as_deref().unwrap_or(&here)),
            extra => help::mistake(&path, format!("too many arguments: {}", extra.join(" "))),
        };
    }
    let agent = match words.as_slice() {
        [name] => match Agent::parse(name) {
            Some(agent) => agent,
            None => return help::mistake(&path, format!("the agents are claude, codex and cursor, not {name}")),
        },
        [] => return help::mistake(&path, "name the agent: claude, codex or cursor"),
        extra => return help::mistake(&path, format!("too many arguments: {}", extra.join(" "))),
    };
    if agent == Agent::Codex && scope == Some(Scope::Project) {
        return fail("Codex keeps its MCP servers for the user only (~/.codex/config.toml): leave out --scope, or give --scope user");
    }
    let outcome = match command {
        "add" => {
            let scope = scope.unwrap_or(if agent == Agent::Codex { Scope::User } else { Scope::Project });
            add(agent, scope, workspace.as_deref(), app, &here)
        }
        _ => remove(agent, scope, workspace.as_deref().unwrap_or(&here)),
    };
    match outcome {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(message) => fail(message),
    }
}

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("kition: {message}");
    ExitCode::FAILURE
}

/// `text` as an absolute folder that exists. On Windows as it is given: the name that `canonicalize` has
/// for it (`\\?\C:\work`) is none that npm's `claude.cmd` can be started in.
fn folder(text: &str) -> Result<PathBuf, String> {
    let path = std::path::absolute(text).map_err(|error| format!("{text}: {error}"))?;
    if !path.is_dir() {
        return Err(format!("--workspace {text}: no such folder"));
    }
    Ok(if cfg!(windows) { path } else { std::fs::canonicalize(&path).unwrap_or(path) })
}

/// The words that start this kition, as the agent is to run it: its absolute path (so the
/// agent finds it whatever its PATH), or, started by the npm package, `npx -y @kition/cli` or npm's
/// `kition` command, which outlive the npm cache and upgrades (`kition_cli::launcher`). An agent is
/// never given one that does not start.
fn this_kition() -> Result<Vec<String>, String> {
    let started = Started::detect()?;
    if let Some(problem) = started.problem() {
        return Err(problem);
    }
    let (program, args) = started.command(cfg!(windows));
    Ok(std::iter::once(program).chain(args).collect())
}

/// Asks `program`, an agent's command, run in `folder`.
fn ask(program: &Path, args: &[String], folder: &Path) -> Result<Output, String> {
    within(Command::new(program).args(args).current_dir(folder), ANSWER).map_err(|error| format!("cannot run {}: {error}", program.display()))
}

/// Runs `program` with `args` in `folder`, saying exactly what it ran, as `safe` has it, and passing on
/// what it said.
fn run_tool(program: &Path, [args, safe]: &[Vec<String>; 2], folder: &Path) -> Result<Output, String> {
    let name = program.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let line: Vec<String> = std::iter::once(name).chain(safe.iter().map(|arg| shell_quote(arg))).collect();
    println!("ran: {}    (in {}; {})", line.join(" "), folder.display(), program.display());
    let output = ask(program, args, folder)?;
    for line in said(&output).lines() {
        println!("  {line}");
    }
    Ok(output)
}

/// What a command said, on both its outputs.
fn said(output: &Output) -> String {
    let [stdout, stderr] = [output.stdout.as_slice(), output.stderr.as_slice()].map(String::from_utf8_lossy);
    let between = if stdout.is_empty() || stdout.ends_with('\n') { "" } else { "\n" };
    format!("{stdout}{between}{stderr}")
}

/// Arguments with nothing in them to hide.
fn plain(args: &[&str]) -> [Vec<String>; 2] {
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    [args.clone(), args]
}

fn program_of(agent: Agent) -> Result<PathBuf, String> {
    let name = agent.name();
    find_program(name).ok_or_else(|| {
        format!("{} is not on the PATH (no `{name}` program found): install it, or add its folder to the PATH, then run this again", agent.title())
    })
}

/// Registers this kition with `agent`, as the app `app` when one is named. A registration that is there
/// keeps what the person put in it. `Ok(false)` when the agent's command refused.
fn add(agent: Agent, scope: Scope, workspace: Option<&Path>, app: Option<&str>, here: &Path) -> Result<bool, String> {
    let project = workspace.unwrap_or(here);
    let server = Server {
        start: this_kition()?,
        app,
        // A project registration serves its folder; a user one the folder the agent works in, unless
        // --workspace fixes one.
        workspace: workspace.or((scope == Scope::Project).then_some(here)).map(|folder| folder.display().to_string()),
        // Cursor fills it in with the folder open in it.
        open_folder: (agent == Agent::Cursor).then_some("${workspaceFolder}"),
    };
    match agent {
        Agent::Claude => add_to_claude(&server, if scope == Scope::Project { "local" } else { "user" }, project),
        Agent::Codex => add_to_codex(&server, project),
        Agent::Cursor => add_to_cursor(&server, &cursor_file(scope, project)?),
    }
}

/// `mcp add` of Claude Code takes no name that is there, so the entry goes first; it comes back when the
/// new one is not taken.
fn add_to_claude(server: &Server, scope: &str, project: &Path) -> Result<bool, String> {
    let program = program_of(Agent::Claude)?;
    let put = |entry: &Value| run_tool(&program, &add_args(SERVER, Some(scope), entry), project);
    let output = put(&server.entry())?;
    if output.status.success() || !said(&output).contains("already exists") {
        return Ok(output.status.success());
    }
    let remove = format!("`claude mcp remove -s {scope} {SERVER}`");
    let file = claude_file()?;
    let old = claude_entry(&file, scope, project).map_err(|problem| {
        format!("Claude Code has an MCP server named {SERVER} already, and what it is could not be read ({problem}), so it stays as it is. To replace it, run {remove}, then this again")
    })?;
    let renewed = server.renewed(&old).ok_or_else(|| theirs("Claude Code", &old, &remove))?;
    let problem = match run_tool(&program, &plain(&["mcp", "remove", "-s", scope, SERVER]), project) {
        Ok(output) if !output.status.success() => return Ok(false),
        Ok(_) => match put(&renewed.entry) {
            Ok(output) if output.status.success() => {
                say_kept(&renewed);
                return Ok(true);
            }
            Ok(_) => "Claude Code did not take the new registration".to_owned(),
            Err(problem) => problem,
        },
        Err(problem) => problem,
    };
    Err(match put(&old) {
        Ok(output) if output.status.success() => format!("{problem}. The one that was there is back"),
        Ok(output) if said(&output).contains("already exists") => format!("{problem}. `claude mcp get {SERVER}` says which one is there now"),
        // With the values it sets: nothing else has them any more.
        _ => {
            let [args, _] = add_args(SERVER, Some(scope), &old);
            let line: Vec<String> = args.iter().map(|arg| shell_quote(arg)).collect();
            format!("{problem}, and the one that was there could not be put back. This does it: claude {}", line.join(" "))
        }
    })
}

/// The file Claude Code keeps the servers of its user and local scopes in.
fn claude_file() -> Result<PathBuf, String> {
    let folder = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|folder| !folder.is_empty()).map(PathBuf::from);
    Ok(folder.map_or_else(person_home, Ok)?.join(".claude.json"))
}

/// The server `kition` in `file`, for the user or for `project`: Claude Code has the servers of the local
/// scope under the folder of the repository, which `project` may be inside.
fn claude_entry(file: &Path, scope: &str, project: &Path) -> Result<Value, String> {
    let text = read_small(file).map_err(|error| format!("{}: {error}", file.display()))?;
    let config: Value = serde_json::from_str(&text).map_err(|error| format!("{} is not JSON: {error}", file.display()))?;
    let server = |of: &Value| of.get("mcpServers")?.get(SERVER).cloned();
    let mut found: Vec<Value> = if scope == "user" {
        server(&config).into_iter().collect()
    } else {
        let folders = config.get("projects").and_then(Value::as_object).into_iter().flatten();
        folders.filter(|(folder, _)| project.starts_with(folder)).filter_map(|(_, of)| server(of)).collect()
    };
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err(format!("{} does not have it", file.display())),
        _ => Err(format!("{} has it for more than one folder", file.display())),
    }
}

/// `codex mcp add` writes over the entry that is there: what it has goes into the new one, or, when the
/// command has no words for it, the entry stays.
fn add_to_codex(server: &Server, project: &Path) -> Result<bool, String> {
    let program = program_of(Agent::Codex)?;
    let file = codex_file()?;
    let there = match read_small(&file) {
        Ok(text) => text.contains(SERVER),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    };
    let mut renewed = Renewed { entry: server.entry(), kept: Vec::new() };
    if there {
        let output = ask(&program, &plain(&["mcp", "get", SERVER, "--json"])[0], project)?;
        if output.status.success() {
            let got: Value = serde_json::from_slice(&output.stdout).map_err(|error| {
                format!("Codex has an MCP server named {SERVER} already, and what it is could not be read ({error}), so it stays as it is")
            })?;
            let (old, others) = codex_entry(&got);
            renewed = server.renewed(&old).ok_or_else(|| theirs("Codex", &old, &format!("`codex mcp remove {SERVER}`")))?;
            if !others.is_empty() {
                let new = &renewed.entry;
                return Err(format!(
                    "the {SERVER} server of Codex has settings that `codex mcp add` would drop ({}), so it stays as it is. In {}, under [mcp_servers.{SERVER}], set\n  command = {}\n  args = {}",
                    others.join(", "),
                    file.display(),
                    new["command"],
                    new["args"]
                ));
            }
        }
    }
    let taken = run_tool(&program, &add_args(SERVER, None, &renewed.entry), project)?.status.success();
    if taken {
        say_kept(&renewed);
    }
    Ok(taken)
}

fn codex_file() -> Result<PathBuf, String> {
    let folder = std::env::var_os("CODEX_HOME").filter(|folder| !folder.is_empty()).map(PathBuf::from);
    Ok(folder.map_or_else(|| person_home().map(|home| home.join(".codex")), Ok)?.join("config.toml"))
}

/// What `codex mcp get --json` says of a server, as an entry of `command`, `args` and `env`, and the names
/// of the settings it has beside those.
fn codex_entry(got: &Value) -> (Value, Vec<String>) {
    let of = |value: &Value| value.as_object().cloned().unwrap_or_default();
    let set = |value: &Value| match value {
        Value::Null | Value::Bool(false) => false,
        Value::Array(items) => !items.is_empty(),
        Value::Object(items) => !items.is_empty(),
        _ => true,
    };
    let (mut entry, mut others) = (Map::new(), Vec::new());
    for (name, value) in of(&got["transport"]).into_iter().filter(|(_, value)| set(value)) {
        match name.as_str() {
            "type" => {}
            "command" | "args" | "url" => drop(entry.insert(name, value)),
            "env" if value.as_object().is_some_and(|env| env.values().all(|value| value.as_str().is_some_and(|value| !value.contains("***")))) => {
                entry.insert(name, value);
            }
            _ => others.push(name),
        }
    }
    let enabled = got["enabled"] != json!(false);
    others.extend((!enabled).then(|| "enabled = false".to_owned()));
    let known = ["name", "transport", "enabled", "disabled_reason", "auth_status"];
    others.extend(of(got).into_iter().filter(|(name, value)| !known.contains(&name.as_str()) && set(value)).map(|(name, _)| name));
    (Value::Object(entry), others)
}

fn add_to_cursor(server: &Server, file: &Path) -> Result<bool, String> {
    let mut config = read_cursor(file)?;
    let servers = servers_of(&mut config, file)?;
    let renewed = match servers.get(SERVER) {
        Some(old) => server.renewed(old).ok_or_else(|| theirs("Cursor", old, &format!("mcpServers.{SERVER} from {}", file.display())))?,
        None => Renewed { entry: server.entry(), kept: Vec::new() },
    };
    servers.insert(SERVER.to_owned(), renewed.entry.clone());
    write_json(file, &config)?;
    let entry = json!({ "command": renewed.entry["command"], "args": renewed.entry["args"] });
    println!("wrote {}: mcpServers.{SERVER} = {entry}", file.display());
    say_kept(&renewed);
    Ok(true)
}

/// Why the entry `old` of `agent` is left as it is; `remove` is what takes it away.
fn theirs(agent: &str, old: &Value, remove: &str) -> String {
    format!(
        "{agent} has an MCP server named {SERVER} already that `kition agent add` did not write, or that was changed since: {}. It stays as it is. Give it another name, or remove it ({remove}), then run this again",
        shown(old)
    )
}

fn say_kept(renewed: &Renewed) {
    if !renewed.kept.is_empty() {
        println!("kept what you had set there: {}", renewed.kept.join("; "));
    }
}

/// Removes the registration from `agent`. `Ok(false)` when there was none or the agent's command
/// refused.
fn remove(agent: Agent, scope: Option<Scope>, project: &Path) -> Result<bool, String> {
    match agent {
        Agent::Claude => {
            let program = program_of(agent)?;
            let mut args = vec!["mcp", "remove", SERVER];
            if let Some(scope) = scope {
                args.extend(["-s", if scope == Scope::Project { "local" } else { "user" }]);
            }
            Ok(run_tool(&program, &plain(&args), project)?.status.success())
        }
        Agent::Codex => Ok(run_tool(&program_of(agent)?, &plain(&["mcp", "remove", SERVER]), project)?.status.success()),
        Agent::Cursor => {
            let scopes = scope.map_or_else(|| vec![Scope::Project, Scope::User], |scope| vec![scope]);
            let mut looked = Vec::new();
            let mut removed = false;
            for scope in scopes {
                let file = cursor_file(scope, project)?;
                looked.push(file.display().to_string());
                if !file.is_file() {
                    continue;
                }
                let mut config = read_cursor(&file)?;
                if servers_of(&mut config, &file)?.remove(SERVER).is_some() {
                    write_json(&file, &config)?;
                    println!("wrote {}: removed mcpServers.{SERVER}", file.display());
                    removed = true;
                }
            }
            if !removed {
                eprintln!("kition: kition is not registered with Cursor (looked in {})", looked.join(" and "));
            }
            Ok(removed)
        }
    }
}

/// A Cursor `mcp.json` as it is; an empty one when there is none.
fn read_cursor(file: &Path) -> Result<Value, String> {
    match read_small(file) {
        Ok(text) if text.trim().is_empty() => Ok(json!({})),
        Ok(text) => {
            let value: Value = serde_json::from_str(&text)
                .map_err(|error| format!("{} is not JSON ({error}): fix it or move it aside, then run this again", file.display()))?;
            if !value.is_object() {
                return Err(format!("{} is not a JSON object: fix it or move it aside, then run this again", file.display()));
            }
            Ok(value)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(error) => Err(format!("cannot read {}: {error}", file.display())),
    }
}

/// The `mcpServers` object of a Cursor `mcp.json`, made when missing.
fn servers_of<'a>(config: &'a mut Value, file: &Path) -> Result<&'a mut Map<String, Value>, String> {
    let object = config.as_object_mut().ok_or_else(|| format!("{} is not a JSON object", file.display()))?;
    object
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("{}: its mcpServers is not an object: fix it, then run this again", file.display()))
}

/// Writes `value` to `file` through a temporary file beside it and one rename.
fn write_json(file: &Path, value: &Value) -> Result<(), String> {
    let folder = file.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(folder).map_err(|error| format!("cannot write {}: {error}", folder.display()))?;
    let scratch = kition_cli::fetch::scratch(folder, ".mcp.json.kition");
    let text = format!("{}\n", serde_json::to_string_pretty(value).unwrap_or_default());
    let written = std::fs::write(&scratch, text).and_then(|()| std::fs::rename(&scratch, file));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&scratch);
        return Err(format!("cannot write {}: {error}", file.display()));
    }
    Ok(())
}

/// Where `kition` is registered with one agent.
pub struct Registrations {
    pub agent: Agent,
    /// Whether the agent is here: its program on the PATH (Cursor: its user folder too).
    pub present: bool,
    /// Each registration found, described.
    pub found: Vec<String>,
    /// Why it could not be told, when it could not.
    pub problem: Option<String>,
}

/// Where `kition` is registered with each agent, for the folder `project` and for the user.
pub fn registrations(project: &Path) -> Vec<Registrations> {
    AGENTS.into_iter().map(|agent| registrations_of(agent, project)).collect()
}

fn registrations_of(agent: Agent, project: &Path) -> Registrations {
    let mut seen = Registrations { agent, present: false, found: Vec::new(), problem: None };
    match agent {
        Agent::Claude | Agent::Codex => {
            let Some(program) = find_program(agent.name()) else { return seen };
            seen.present = true;
            let args: &[&str] = if agent == Agent::Claude { &["mcp", "get", SERVER] } else { &["mcp", "get", SERVER, "--json"] };
            match ask(&program, &plain(args)[0], project) {
                Ok(output) if output.status.success() => {
                    let said = String::from_utf8_lossy(&output.stdout).into_owned();
                    let described = match serde_json::from_str::<Value>(&said) {
                        Ok(value) => command_line(value.get("transport").unwrap_or(&value)),
                        Err(_) => said.lines().map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("; "),
                    };
                    seen.found.push(described);
                }
                Ok(_) => {}
                Err(problem) => seen.problem = Some(problem),
            }
        }
        Agent::Cursor => {
            seen.present = find_program("cursor").is_some() || person_home().is_ok_and(|home| home.join(".cursor").is_dir());
            for scope in [Scope::Project, Scope::User] {
                let Ok(file) = cursor_file(scope, project) else { continue };
                if !file.is_file() {
                    continue;
                }
                match read_cursor(&file) {
                    Ok(config) => {
                        if let Some(entry) = config.pointer(&format!("/mcpServers/{SERVER}")) {
                            seen.found.push(format!("{}: {}", file.display(), command_line(entry)));
                        }
                    }
                    Err(problem) => seen.problem = Some(problem),
                }
            }
        }
    }
    seen
}

fn list(project: &Path) -> ExitCode {
    for seen in registrations(project) {
        let title = seen.agent.title();
        if let Some(problem) = &seen.problem {
            println!("{title}: {problem}");
        } else if !seen.present && seen.found.is_empty() {
            println!("{title}: not here (no `{}` on the PATH)", seen.agent.name());
        } else if seen.found.is_empty() {
            println!("{title}: kition is not registered: kition agent add {}", seen.agent.name());
        } else {
            for found in &seen.found {
                println!("{title}: {found}");
            }
        }
    }
    ExitCode::SUCCESS
}
