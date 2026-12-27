//! `kition agent <command>`: registers `kition mcp` as the MCP server named `kition` with an
//! agent, removes it, and lists where it is registered.
//!
//! Claude Code and Codex register it through their own commands (`claude mcp add`, `codex mcp
//! add`), found on the PATH; Cursor's `mcp.json` is written here. What is registered already is read
//! from the file each agent keeps, and what cannot be read is never taken for nothing. The agents'
//! programs and the person's home folder come from the environment (`PATH`, `HOME`, `USERPROFILE`
//! on Windows), so tests run against stand-ins and a home of their own.
//!
//! Two `kition agent` take turns at one agent, whichever Kition home each has, and Cursor's file is read
//! again just before it is replaced: what another program put in it meanwhile stays. A registration that
//! Claude Code's command has to take out before it takes the new one is kept beside its file until then
//! ([`Taken`]).

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Output};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use kition_cli::home::{Home, read_small};
use kition_cli::index::short_name;
use kition_cli::launcher::Started;
use kition_cli::run::within;

use super::entry::{Ours, Server, quoted, starts};
use super::{Args, help, json_edit};

/// The name the server is registered under.
const SERVER: &str = "kition";

/// How long an agent's command is waited for.
const ANSWER: Duration = Duration::from_secs(60);

/// How long another `kition agent` is waited for: it may have three commands of the agent to wait for.
const TURN: Duration = Duration::from_secs(200);

/// How often a file is changed anew that another program keeps changing.
const TRIES: usize = 20;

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
    #[cfg(unix)]
    end_with_what_it_runs();
    let _turns = match turns(agent) {
        Ok(turns) => turns,
        Err(message) => return fail(message),
    };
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

/// The turn of this program at what `agent` has registered: in this Kition home, and in the one every person
/// has, for a `kition` with another `KITION_HOME` changes the same files. All take the two in this order, and
/// each under its own name, for the homes may be one.
fn turns(agent: Agent) -> Result<[Option<File>; 2], String> {
    let mut said = false;
    let mut wait = || {
        if !std::mem::replace(&mut said, true) {
            eprintln!("kition: another kition is changing what {} has registered: waiting for it", agent.title());
        }
    };
    let start = Instant::now();
    let here = Home::from_env()?.turn_at(agent.name(), TURN, &mut wait)?;
    let rest = TURN.saturating_sub(start.elapsed());
    let everywhere = match person_home() {
        Ok(home) => Home::at(home.join(".kition")).turn_at(&format!("{}-of-every-home", agent.name()), rest, &mut wait)?,
        Err(_) => None,
    };
    Ok([here, everywhere])
}

/// From here Ctrl+C ends the command of an agent that this one waits for too: what a person stopped registers
/// nothing any more.
#[cfg(unix)]
fn end_with_what_it_runs() {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
    let signals = {
        let _entered = runtime.enter();
        super::gateway::stop_signals()
    };
    std::thread::spawn(move || {
        let code = match runtime.block_on(signals) {
            "SIGHUP" => 129,
            "SIGTERM" => 143,
            _ => 130,
        };
        kition_cli::run::stop_all();
        std::process::exit(code);
    });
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

/// Runs `program`, the command of `agent`, with `args` in `folder`, saying exactly what it ran and passing
/// on what it said. Nothing a person set in a registration is ever among `args`: every program on this
/// machine can read a command line.
fn run_tool(agent: Agent, program: &Path, args: &[String], folder: &Path) -> Result<Output, String> {
    println!("ran: {} {}    (in {}; {})", agent.name(), quoted(args), folder.display(), program.display());
    let output = within(Command::new(program).args(args).current_dir(folder), ANSWER)
        .map_err(|error| format!("cannot tell what {} did: {error}", program.display()))?;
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

/// `mcp add` for `entry`, which both agents take alike.
fn add_args(scope: Option<&str>, entry: &Ours) -> Vec<String> {
    let scope = scope.map(|scope| ["-s", scope]).into_iter().flatten();
    let words = ["mcp", "add"].into_iter().chain(scope).chain([SERVER, "--"]);
    words.map(str::to_owned).chain(entry.words()).collect()
}

fn remove_args(scope: Option<&str>) -> Vec<String> {
    let scope = scope.map(|scope| ["-s", scope]).into_iter().flatten();
    ["mcp", "remove", SERVER].into_iter().chain(scope).map(str::to_owned).collect()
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
    let shown = |folder: &Path| folder.display().to_string();
    let server = Server {
        start: this_kition()?,
        app,
        workspace: workspace.map(shown),
        // A project registration serves its folder; a user one the folder the agent works in, for which
        // Cursor fills in the folder that is open in it.
        folder: match (scope, agent) {
            (Scope::Project, _) => Some(shown(here)),
            (Scope::User, Agent::Cursor) => Some("${workspaceFolder}".to_owned()),
            (Scope::User, _) => None,
        },
    };
    match agent {
        Agent::Claude => add_to_claude(&server, claude_scope(scope), project),
        Agent::Codex => add_to_codex(&server, project),
        Agent::Cursor => add_to_cursor(&server, &cursor_file(scope, project)?),
    }
}

/// What `kition agent add` makes of the entry that is there.
struct Change {
    old: Option<Ours>,
    new: Ours,
}

impl Change {
    /// `old` is the entry of `agent` at `place`, when there is one. An error when it is somebody's own.
    fn of(agent: Agent, server: &Server, old: Option<&Value>, place: &str) -> Result<Self, String> {
        let Some(old) = old else { return Ok(Self { old: None, new: server.entry() }) };
        let old = Ours::read(old).ok_or_else(|| {
            let title = agent.title();
            format!(
                "{title} has an MCP server named {SERVER} that `kition agent add` did not write ({}; {place}). It stays as it is. Give it another name there, or take it out, then run this again",
                starts(old)
            )
        })?;
        Ok(Self { new: server.renewed(&old), old: Some(old) })
    }

    /// Whether there is nothing to do, and says so.
    fn is_done(&self, agent: Agent) -> bool {
        let done = self.old.as_ref() == Some(&self.new);
        if done {
            println!("{} has it already: {}", agent.title(), self.new.shown());
        }
        done
    }

    /// Refuses an entry with something of the person's in it, for an agent whose command writes entries
    /// whole: it would drop that, or have to be told it on a command line. `is` stands between the name and
    /// the value in the agent's file.
    fn fits_the_command(&self, agent: Agent, place: &str, is: &str) -> Result<(), String> {
        if self.new.is_plain() {
            return Ok(());
        }
        let words = self.new.own_words();
        let more = if self.new.has_more() { ", then the arguments you added" } else { "" };
        Err(format!(
            "the {SERVER} server of {} has settings of yours ({}), so it stays as it is. For it to start this kition, set in {place}\n  command{is}{}\n  args{is}{}{more}",
            agent.title(),
            self.new.persons(),
            json!(words[0]),
            json!(words[1..]),
        ))
    }
}

/// `mcp add` of Claude Code takes no name that is there, so the entry goes first; it comes back when the
/// new one is not taken.
fn add_to_claude(server: &Server, scope: &str, project: &Path) -> Result<bool, String> {
    let program = program_of(Agent::Claude)?;
    let file = claude_file()?;
    let there = claude_entries(&file, scope, project)?;
    let taken = Taken::beside(&file, scope, project);
    let run = |args: &[String]| run_tool(Agent::Claude, &program, args, project);
    let put = |entry: &Ours| run(&add_args(Some(scope), entry));
    let (mine, above): (Vec<_>, Vec<_>) = there.iter().partition(|entry| entry.is_of(project));
    let ([mine], []) = (mine.as_slice(), above.as_slice()) else {
        if !mine.is_empty() {
            let folders: Vec<String> = there.iter().map(|entry| entry.place(&file)).collect();
            return Err(format!(
                "Claude Code has an MCP server named {SERVER} for this folder more than once, so they stay as they are: {}",
                folders.join("; ")
            ));
        }
        // One that was taken out when `kition` was stopped goes on where it was.
        let was = if there.is_empty() { taken.read()? } else { None };
        let new = was.as_ref().map_or_else(|| server.entry(), |was| server.renewed(was));
        let output = put(&new)?;
        if output.status.success() && was.is_some() {
            println!("the app and folder are those of the registration that was being renewed when kition was stopped");
            forget_when_back(&taken, &new, &file, scope, project)?;
        }
        if output.status.success() || !said(&output).contains("already exists") {
            return Ok(output.status.success());
        }
        return Err(match above.first() {
            Some(above) => format!("Claude Code has it for a folder that this one is in ({}): run this again there", above.place(&file)),
            None => format!("Claude Code has it already, and {} does not say what it is, so it stays as it is", file.display()),
        });
    };
    let place = mine.place(&file);
    let change = Change::of(Agent::Claude, server, Some(&mine.entry), &place)?;
    if change.is_done(Agent::Claude) {
        return Ok(true);
    }
    change.fits_the_command(Agent::Claude, &place, ": ")?;
    let Some(old) = &change.old else { return Err(format!("{place} is gone: run this again")) };
    taken.keep(old)?;
    let problem = match run(&remove_args(Some(scope))) {
        Ok(output) if output.status.success() => match put(&change.new) {
            Ok(output) if output.status.success() => return forget_when_back(&taken, &change.new, &file, scope, project).map(|()| true),
            Ok(_) => "Claude Code did not take the new registration".to_owned(),
            Err(problem) => problem,
        },
        Ok(_) => "Claude Code did not take the old registration away".to_owned(),
        Err(problem) => problem,
    };
    let problem = match put(old) {
        Ok(output) if output.status.success() => format!("{problem}. The one that was there is back"),
        Ok(output) if said(&output).contains("already exists") => format!("{problem}. There still is one: `kition agent list` says which"),
        _ => format!("{problem}, and the one that was there could not be put back. This does it: claude {}", quoted(&add_args(Some(scope), old))),
    };
    // What is kept stays when it did not come back, and this problem is the one to say.
    let _ = forget_when_back(&taken, old, &file, scope, project);
    Err(problem)
}

/// Forgets what is `taken` once Claude Code's `file` has the registration `back`: that its command ended well
/// does not say so, and another program's server of that name is not it.
fn forget_when_back(taken: &Taken, back: &Ours, file: &Path, scope: &str, project: &Path) -> Result<(), String> {
    let there = claude_entries(file, scope, project)?;
    let is_back = there.iter().filter_map(|entry| Ours::read(&entry.entry)).any(|ours| ours.words() == back.words());
    if is_back { taken.forget().map(drop) } else { Ok(()) }
}

/// What `kition agent add` keeps of a registration that Claude Code's command takes out before it takes the new
/// one, beside Claude Code's file: `{ of: { scope, project }, server: { command, args } }`, with nothing of a
/// person's in it. It goes when Claude Code has one again. When `kition` was stopped in between, the next
/// `kition agent add` for the same scope and folder goes on from it; nothing is put back without being asked for.
struct Taken {
    file: PathBuf,
    of: Value,
}

impl Taken {
    /// Beside Claude Code's `file`, for `scope`; `project` is told apart in the local one.
    fn beside(file: &Path, scope: &str, project: &Path) -> Self {
        let project = (scope != claude_scope(Scope::User)).then(|| project.display().to_string());
        let of = json!({ "scope": scope, "project": project });
        let key = hex::encode(&Sha256::digest(of.to_string().as_bytes())[..8]);
        Self { file: file.with_file_name(format!(".claude.json.kition-{key}")), of }
    }

    /// The registration that is kept. An error when something else is there: that is somebody's.
    fn read(&self) -> Result<Option<Ours>, String> {
        let is_file = match std::fs::symlink_metadata(&self.file) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(format!("cannot read {}: {error}", self.file.display())),
            Ok(there) => there.is_file(),
        };
        let text = if is_file { text_of(&self.file)? } else { None };
        let old = text.and_then(|text| {
            let kept = serde_json::from_str::<Value>(&text).ok()?;
            // To the letter: with anything else in it, it is a person's.
            Ours::read(&kept["server"]).filter(|old| self.text(old) == text)
        });
        old.map(Some).ok_or_else(|| {
            let file = self.file.display();
            format!("{file} is where `kition agent add` keeps a registration, and is not one: move it elsewhere, then run this again")
        })
    }

    fn text(&self, old: &Ours) -> String {
        let words = old.words();
        format!("{}\n", json!({ "of": self.of, "server": { "command": words[0], "args": words[1..] } }))
    }

    /// Keeps `old`. One that is there already is of an earlier time, and stays until this one has its place.
    fn keep(&self, old: &Ours) -> Result<(), String> {
        let before = self.read()?.map(|before| self.text(&before));
        if replace(&self.file, before.as_deref(), &self.text(old))? {
            Ok(())
        } else {
            Err(format!("{} came there a moment ago: run this again", self.file.display()))
        }
    }

    /// Whether one was kept.
    fn forget(&self) -> Result<bool, String> {
        if self.read()?.is_none() {
            return Ok(false);
        }
        let deleted = std::fs::remove_file(&self.file);
        deleted.map(|()| true).map_err(|error| format!("cannot delete {}, which is not needed any more: {error}", self.file.display()))
    }
}

fn claude_scope(scope: Scope) -> &'static str {
    if scope == Scope::Project { "local" } else { "user" }
}

/// The file Claude Code keeps the servers of its user and local scopes in.
fn claude_file() -> Result<PathBuf, String> {
    let folder = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|folder| !folder.is_empty()).map(PathBuf::from);
    Ok(folder.map_or_else(person_home, Ok)?.join(".claude.json"))
}

/// A server `kition` that Claude Code keeps for the user, or for `folder`.
struct ClaudeEntry {
    folder: Option<String>,
    entry: Value,
}

impl ClaudeEntry {
    /// Whether it is the user's, or for the folder `project`: kept under it, or a `kition mcp` that edits
    /// it, for Claude Code keeps one of a folder in a repository under the repository.
    fn is_of(&self, project: &Path) -> bool {
        self.folder.as_ref().is_none_or(|folder| Path::new(folder) == project) || Ours::read(&self.entry).is_some_and(|ours| ours.edits(project))
    }

    fn place(&self, file: &Path) -> String {
        match &self.folder {
            Some(folder) => format!("projects[{}].mcpServers.{SERVER} in {}", json!(folder), file.display()),
            None => format!("mcpServers.{SERVER} in {}", file.display()),
        }
    }
}

/// The servers `kition` in `file` for `scope`: the user's, or those of `project` and of the folders it is in,
/// for Claude Code keeps the servers of its local scope under the folder of the repository.
fn claude_entries(file: &Path, scope: &str, project: &Path) -> Result<Vec<ClaudeEntry>, String> {
    let Some((_, config)) = read_config(file)? else { return Ok(Vec::new()) };
    if scope == "user" {
        return Ok(server_in(&config).map(|entry| ClaudeEntry { folder: None, entry }).into_iter().collect());
    }
    let folders = config.get("projects").and_then(Value::as_object).into_iter().flatten().filter(|(folder, _)| project.starts_with(folder));
    Ok(folders.filter_map(|(folder, of)| Some(ClaudeEntry { folder: Some(folder.clone()), entry: server_in(of)? })).collect())
}

/// The server `kition` in the `.mcp.json` of `project`, which those who have the folder share. `kition
/// agent` writes none there.
fn shared_entry(project: &Path) -> Result<Option<Value>, String> {
    Ok(read_config(&project.join(".mcp.json"))?.and_then(|(_, config)| server_in(&config)))
}

/// `codex mcp add` writes over the entry that is there.
fn add_to_codex(server: &Server, project: &Path) -> Result<bool, String> {
    let program = program_of(Agent::Codex)?;
    let file = codex_file()?;
    let place = format!("[mcp_servers.{SERVER}] of {}", file.display());
    let change = Change::of(Agent::Codex, server, codex_entry(&file)?.as_ref(), &place)?;
    if change.is_done(Agent::Codex) {
        return Ok(true);
    }
    change.fits_the_command(Agent::Codex, &place, " = ")?;
    Ok(run_tool(Agent::Codex, &program, &add_args(None, &change.new), project)?.status.success())
}

fn codex_file() -> Result<PathBuf, String> {
    let folder = std::env::var_os("CODEX_HOME").filter(|folder| !folder.is_empty()).map(PathBuf::from);
    Ok(folder.map_or_else(|| person_home().map(|home| home.join(".codex")), Ok)?.join("config.toml"))
}

/// The server `kition` in Codex's `file`: its command, its arguments, and the names of all else it has.
/// `None` when it is not there; an error when that cannot be told.
fn codex_entry(file: &Path) -> Result<Option<Value>, String> {
    let shown = file.display();
    let text = match read_small(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("cannot read {shown}: {error}")),
    };
    let config = toml_edit::Document::parse(text.as_str()).map_err(|error| {
        // Not the parser's own words: they have the line in them, which may hold a secret.
        let before = error.span().and_then(|span| text.get(..span.start)).unwrap_or_default();
        format!("{shown} is not TOML (line {}): fix it, then run this again", before.matches('\n').count() + 1)
    })?;
    let Some(servers) = config.get("mcp_servers") else { return Ok(None) };
    let servers = servers.as_table_like().ok_or_else(|| format!("{shown}: its mcp_servers is not a table: fix it, then run this again"))?;
    let Some(server) = servers.get(SERVER) else { return Ok(None) };
    let text = |item: Option<&str>| item.map_or(Value::Null, Value::from);
    let entry = server.as_table_like().map(|server| {
        let settings = server.iter().map(|(name, item)| {
            let value = match name {
                "command" | "url" => text(item.as_str()),
                "args" => item.as_array().map_or(Value::Null, |args| args.iter().map(|arg| text(arg.as_str())).collect()),
                "env" => item.as_table_like().map_or(Value::Null, |env| env.iter().map(|(name, _)| (name.to_owned(), Value::Null)).collect()),
                _ => Value::Null,
            };
            (name.to_owned(), value)
        });
        settings.collect::<Value>()
    });
    Ok(Some(entry.unwrap_or_default()))
}

/// Cursor's file is written here, so whatever a person has in the entry stays.
fn add_to_cursor(server: &Server, file: &Path) -> Result<bool, String> {
    let set = |text: &str, name: &str, value: Value| {
        json_edit::set(text, &["mcpServers", SERVER, name], &value.to_string()).map_err(|why| not_editable(file, &why))
    };
    for _ in 0..TRIES {
        let there = read_config(file)?;
        let entry = there.as_ref().and_then(|(_, config)| server_in(config));
        let change = Change::of(Agent::Cursor, server, entry.as_ref(), &format!("mcpServers.{SERVER} in {}", file.display()))?;
        if change.is_done(Agent::Cursor) {
            return Ok(true);
        }
        let was = there.as_ref().map(|(text, _)| text.as_str());
        let words = change.new.words();
        let text = set(was.unwrap_or("{}\n"), "command", json!(words[0]))?;
        if replace(file, was, &set(&text, "args", json!(words[1..]))?)? {
            println!("wrote {}: mcpServers.{SERVER} starts {}", file.display(), change.new.shown());
            return Ok(true);
        }
    }
    Err(never_still(file))
}

/// Takes the server `kition` out of Cursor's `file`; `false` when it is gone or became somebody's own.
fn take_from_cursor(file: &Path) -> Result<bool, String> {
    for _ in 0..TRIES {
        let Some((was, config)) = read_config(file)? else { return Ok(false) };
        if server_in(&config).as_ref().and_then(Ours::read).is_none() {
            return Ok(false);
        }
        let text = json_edit::without(&was, &["mcpServers", SERVER]).map_err(|why| not_editable(file, &why))?;
        if replace(file, Some(&was), &text)? {
            println!("wrote {}: removed mcpServers.{SERVER}", file.display());
            return Ok(true);
        }
    }
    Err(never_still(file))
}

fn never_still(file: &Path) -> String {
    format!("another program keeps changing {}, so it stays as it is: try again in a moment", file.display())
}

fn not_editable(file: &Path, why: &str) -> String {
    format!("{}: {why}: fix it, then run this again", file.display())
}

/// Removes the registration from `agent`: each that `kition agent add` would renew, whatever a person set in
/// it. One of somebody's own, or of another folder, stays and is named. `Ok(false)` when none was removed or
/// the agent's command refused.
fn remove(agent: Agent, scope: Option<Scope>, project: &Path) -> Result<bool, String> {
    let scopes = scope.map_or_else(|| vec![Scope::Project, Scope::User], |scope| vec![scope]);
    let mut left = Vec::new();
    let mut is_ours = |entry: &Value, place: &str| {
        let ours = Ours::read(entry).is_some();
        if !ours {
            left.push(format!("{place} is not one that `kition agent add` wrote ({}): it stays", starts(entry)));
        }
        ours
    };
    let removed = match agent {
        Agent::Claude => {
            let (program, file) = (program_of(agent)?, claude_file()?);
            let (mut going, mut forgot) = (Vec::new(), false);
            let mut elsewhere = Vec::new();
            for scope in scopes.into_iter().map(claude_scope) {
                let there = claude_entries(&file, scope, project)?;
                // Nor is one to come back that was taken out.
                if there.is_empty() && Taken::beside(&file, scope, project).forget()? {
                    println!("forgot the registration that was being renewed when kition was stopped");
                    forgot = true;
                }
                // Which of several goes is Claude Code's to say.
                let sure = there.len() == 1;
                for entry in &there {
                    let place = entry.place(&file);
                    if !sure {
                        elsewhere.push(format!("{place} is one of several for this folder: it stays"));
                    } else if !entry.is_of(project) {
                        elsewhere.push(format!("{place} is for that folder: it stays (run this there to remove it)"));
                    } else if is_ours(&entry.entry, &place) {
                        going.push(scope);
                    }
                }
            }
            if scope != Some(Scope::User) && shared_entry(project).is_ok_and(|entry| entry.is_some()) {
                elsewhere
                    .push(format!("mcpServers.{SERVER} in {} is there for all who have the folder: it stays", project.join(".mcp.json").display()));
            }
            if going.is_empty() && !forgot && left.is_empty() && elsewhere.is_empty() {
                eprintln!("kition: kition is not registered with Claude Code (looked in {})", file.display());
            }
            left.append(&mut elsewhere);
            let mut removed = forgot || !going.is_empty();
            for scope in going {
                let done = run_tool(agent, &program, &remove_args(Some(scope)), project)?.status.success();
                if done {
                    Taken::beside(&file, scope, project).forget()?;
                }
                removed &= done;
            }
            removed
        }
        Agent::Codex => {
            let (program, file) = (program_of(agent)?, codex_file()?);
            let there = codex_entry(&file)?;
            // One that is not there is Codex's to say.
            there.is_none_or(|entry| is_ours(&entry, &format!("[mcp_servers.{SERVER}] of {}", file.display())))
                && run_tool(agent, &program, &remove_args(None), project)?.status.success()
        }
        Agent::Cursor => {
            let (mut looked, mut going) = (Vec::new(), Vec::new());
            for scope in scopes {
                let file = cursor_file(scope, project)?;
                if let Some((text, config)) = read_config(&file)?
                    && let Some(entry) = server_in(&config)
                    && is_ours(&entry, &format!("mcpServers.{SERVER} in {}", file.display()))
                {
                    json_edit::without(&text, &["mcpServers", SERVER]).map_err(|why| not_editable(&file, &why))?;
                    going.push(file.clone());
                }
                looked.push(file.display().to_string());
            }
            if going.is_empty() && left.is_empty() {
                eprintln!("kition: kition is not registered with Cursor (looked in {})", looked.join(" and "));
            }
            let mut removed = false;
            for file in &going {
                removed |= take_from_cursor(file)?;
            }
            removed
        }
    };
    for left in left {
        eprintln!("kition: {left}");
    }
    Ok(removed)
}

/// The text of an agent's JSON `file` and what it says; `None` when it is not there or empty. An error when
/// it cannot be read: what it holds is then not known.
fn read_config(file: &Path) -> Result<Option<(String, Value)>, String> {
    let shown = file.display();
    let Some(text) = text_of(file)? else { return Ok(None) };
    let config: Value = serde_json::from_str(&text).map_err(|error| format!("{shown} is not JSON ({error}): fix it, then run this again"))?;
    let fits = config.as_object().is_some_and(|config| config.get("mcpServers").is_none_or(Value::is_object));
    if !fits {
        return Err(format!("{shown}: it, or its mcpServers, is not a JSON object: fix it, then run this again"));
    }
    Ok(Some((text, config)))
}

/// The text of `file`; `None` when it is not there or empty.
fn text_of(file: &Path) -> Result<Option<String>, String> {
    match read_small(file) {
        Ok(text) => Ok(Some(text).filter(|text| !text.trim().is_empty())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("cannot read {}: {error}", file.display())),
    }
}

/// The server `kition` among the `mcpServers` of `config`.
fn server_in(config: &Value) -> Option<Value> {
    config.get("mcpServers")?.get(SERVER).cloned()
}

/// Puts `text`, made of the text `was`, in the place of `file` through a temporary file beside it and one
/// rename; `false`, and nothing is written, when the file has another text by then: it holds what another
/// program wrote. A link stays one, and the file keeps who may read it: other servers' keys may be in it.
fn replace(file: &Path, was: Option<&str>, text: &str) -> Result<bool, String> {
    let cannot = |error: std::io::Error| format!("cannot write {}: {error}", file.display());
    let (real, permissions) = if std::fs::symlink_metadata(file).is_ok() {
        let real = std::fs::canonicalize(file).map_err(cannot)?;
        let permissions = std::fs::metadata(&real).map_err(cannot)?.permissions();
        if permissions.readonly() {
            return Err(format!("{} is not to be written to: allow it, then run this again", file.display()));
        }
        (real, Some(permissions))
    } else {
        (file.to_path_buf(), None)
    };
    let folder = real.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(folder).map_err(cannot)?;
    let scratch = kition_cli::fetch::scratch(folder, ".mcp.json.kition");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if permissions.is_some() {
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    let mut new = options.open(&scratch).map_err(cannot)?;
    let written = (|| {
        new.write_all(text.as_bytes())?;
        if let Some(permissions) = permissions {
            new.set_permissions(permissions)?;
        }
        new.sync_all()
    })();
    drop(new);
    let done = written.map_err(cannot).and_then(|()| {
        if text_of(&real)?.as_deref() != was {
            return Ok(false);
        }
        std::fs::rename(&scratch, &real).map(|()| true).map_err(cannot)
    });
    if !matches!(done, Ok(true)) {
        let _ = std::fs::remove_file(&scratch);
    }
    done
}

/// Where `kition` is registered with one agent.
pub struct Registrations {
    pub agent: Agent,
    /// Whether the agent is here: its program on the PATH (Cursor: its user folder too).
    pub present: bool,
    /// Each registration found, described.
    pub found: Vec<String>,
    /// Each server named `kition` that is somebody's own, described.
    pub others: Vec<String>,
    /// Why it could not be told, when it could not.
    pub problem: Option<String>,
}

/// Where `kition` is registered with each agent, for the folder `project` and for the user.
pub fn registrations(project: &Path) -> Vec<Registrations> {
    AGENTS.into_iter().map(|agent| registrations_of(agent, project)).collect()
}

/// Read from the files the agents keep: their own commands also say the values that a person set.
fn registrations_of(agent: Agent, project: &Path) -> Registrations {
    let mut seen = Registrations { agent, present: find_program(agent.name()).is_some(), found: Vec::new(), others: Vec::new(), problem: None };
    let looked: Vec<Result<Vec<(String, Value)>, String>> = match agent {
        Agent::Claude | Agent::Codex if !seen.present => return seen,
        Agent::Claude => vec![
            claude_registered("local", project),
            claude_registered("user", project),
            shared_entry(project).map(|entry| entry.map(|entry| (".mcp.json: ".to_owned(), entry)).into_iter().collect()),
        ],
        Agent::Codex => {
            let entry = codex_file().and_then(|file| codex_entry(&file));
            vec![entry.map(|entry| entry.map(|entry| (String::new(), entry)).into_iter().collect())]
        }
        Agent::Cursor => {
            seen.present |= person_home().is_ok_and(|home| home.join(".cursor").is_dir());
            [Scope::Project, Scope::User].map(|scope| cursor_registered(scope, project)).into()
        }
    };
    for found in looked {
        match found {
            Ok(entries) => {
                for (place, entry) in entries {
                    match Ours::read(&entry) {
                        Some(ours) => seen.found.push(format!("{place}{}", ours.shown())),
                        None => seen.others.push(format!("{place}a server named {SERVER} that is not kition's ({})", starts(&entry))),
                    }
                }
            }
            Err(problem) => seen.problem = Some(problem),
        }
    }
    seen
}

/// The servers `kition` of Claude Code's `scope`, each with where it is.
fn claude_registered(scope: &str, project: &Path) -> Result<Vec<(String, Value)>, String> {
    let entries = claude_entries(&claude_file()?, scope, project)?.into_iter();
    Ok(entries.map(|one| (one.folder.map_or_else(|| "user: ".to_owned(), |folder| format!("{folder}: ")), one.entry)).collect())
}

/// The server `kition` in Cursor's file for `scope`, with where it is.
fn cursor_registered(scope: Scope, project: &Path) -> Result<Vec<(String, Value)>, String> {
    let file = cursor_file(scope, project)?;
    let entry = read_config(&file)?.and_then(|(_, config)| server_in(&config));
    Ok(entry.map(|entry| (format!("{}: ", file.display()), entry)).into_iter().collect())
}

fn list(project: &Path) -> ExitCode {
    for seen in registrations(project) {
        let title = seen.agent.title();
        for found in seen.found.iter().chain(&seen.others).chain(&seen.problem) {
            println!("{title}: {found}");
        }
        if !seen.found.is_empty() || seen.problem.is_some() {
            continue;
        }
        if seen.present || !seen.others.is_empty() {
            println!("{title}: kition is not registered: kition agent add {}", seen.agent.name());
        } else {
            println!("{title}: not here (no `{}` on the PATH)", seen.agent.name());
        }
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What another program wrote after the text was read is never written over, and is changed next.
    #[test]
    fn a_file_that_changed_since_it_was_read_is_not_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("mcp.json");
        std::fs::write(&file, "theirs").unwrap();
        for was in [None, Some("as it was read")] {
            assert_eq!(replace(&file, was, "mine"), Ok(false));
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "theirs");
        }
        assert_eq!(replace(&file, Some("theirs"), "mine"), Ok(true));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "mine");
        std::fs::remove_file(&file).unwrap();
        assert_eq!(replace(&file, Some("mine"), "again"), Ok(false), "it was taken away");
        assert_eq!(replace(&file, None, "again"), Ok(true));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "nothing is left beside it");
    }
}
