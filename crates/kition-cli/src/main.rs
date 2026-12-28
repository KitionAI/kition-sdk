//! `kition`: the Kition command line. See `kition --help` and `docs/sdk/cli.md`. Each command is
//! a module of `commands/`.

mod commands;

use std::process::ExitCode;
use std::sync::Arc;

use commands::{agent, doctor, gateway, help, kit, template};
use kition_cli::app_use::AppUse;
use kition_cli::home::Home;
use kition_cli::index::{self, Source};
use kition_cli::{VERSION, relay, supply};

const MCP_STORE_USAGE: &str = "
the kit store (kition mcp only):
  with no --workspace, the workspace is the folder kition mcp starts in; it is named on stderr
  with no --kit and no --kits-dir, the kits are those installed in the store (KITION_HOME, default
  ~/.kition: kits/<kit>/<version>/), and a kit the index lists that is not installed is installed
  when the agent first names a file of it (through kit_inspect, or any kit_* tool with --unified);
  the server then announces its new tools (notifications/tools/list_changed)
  --no-install           install nothing: a file of a kit not installed answers how to install it
  --index <address or file>  the kit index (default KITION_INDEX, else the SDK's kit index)

the gateway (kition mcp only):
  when a kition gateway serves the same workspace (its lockfile under KITION_HOME/run/ names a
  live one), every message goes to it and its kits answer: a file open in a kit editor attached to
  it is edited live; the kit options above are then the gateway's. Without one, or when it stops,
  the kits run in this process, which hands over to a gateway that starts later
  --no-relay             never relay: always serve in this process

the app that starts it (kition mcp only):
  --app <name>           which app this server is for, lowercase letters and digits, as
                         `kition agent add --app <name>` registers it. When the app calls a tool,
                         KITION_HOME/apps/<name>.seen has the time (written once an hour), which
                         Kition Desktop shows; it stays on this machine
";

fn main() -> ExitCode {
    // Before anything else: Kition Desktop may be cleaning up after an update now.
    let _held = match Home::hold_command() {
        Ok(held) => held,
        Err(message) => {
            eprintln!("kition: {message}");
            return ExitCode::FAILURE;
        }
    };
    // What kits and agents are told is running is this kition, not the crate that serves them.
    kition_kits::set_version(VERSION);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        None | Some("--help" | "-h" | "help") => help::print(&[]),
        Some("--version" | "-V" | "version") => {
            println!("kition {VERSION} (kit protocol {}, index format {})", kition_cli::protocol(), index::SCHEMA_VERSION);
            ExitCode::SUCCESS
        }
        Some("kit") => kit::run(rest),
        Some("resources") => commands::resources::run(rest),
        Some("media") => commands::media::run(rest),
        Some("agent") => agent::run(rest),
        Some("template") => template::run(rest),
        Some("doctor") => doctor::run(rest),
        Some("mcp") => mcp(rest.to_vec()),
        Some("gateway") => gateway_command(rest.to_vec()),
        Some("serve") => serve(args),
        Some(other) if other.starts_with('-') => {
            eprintln!("kition: unknown option {other}\nrun `kition --help` for the commands");
            ExitCode::from(2)
        }
        Some(other) => help::unknown(&[], other),
    }
}

/// `<name> <value>` and `<name>=<value>` taken out of `args`: the rest, and the last value. `what`
/// says what the value is.
fn take_value(args: Vec<String>, name: &str, what: &str) -> Result<(Vec<String>, Option<String>), String> {
    let mut rest = Vec::new();
    let mut value = None;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == name {
            value = Some(args.next().filter(|value| !value.is_empty()).ok_or_else(|| format!("{name} needs {what}"))?);
        } else if let Some(given) = arg.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')) {
            value = Some(given.to_owned());
        } else {
            rest.push(arg);
        }
    }
    Ok((rest, value))
}

/// `--index <value>` taken out of `kition mcp`'s arguments, and whether `--no-install` was given;
/// the rest are `kition-kits-mcp`'s.
fn take_store_flags(args: Vec<String>) -> Result<(Vec<String>, Option<String>, bool), String> {
    let (mut rest, index) = take_value(args, "--index", "an address or a file")?;
    let given = rest.len();
    rest.retain(|arg| arg != "--no-install");
    let installs = rest.len() == given;
    Ok((rest, index, installs))
}

/// `--app <name>` taken out of `kition mcp`'s arguments: the app this server is for.
fn take_app(args: Vec<String>) -> Result<(Vec<String>, Option<String>), String> {
    let (rest, app) = take_value(args, "--app", "a name")?;
    match app {
        Some(app) if !index::short_name(&app) => Err(format!("--app is lowercase letters and digits, a letter first, not {app}")),
        app => Ok((rest, app)),
    }
}

/// The kit store `kition mcp` and `kition gateway` serve from, with the index and install flags.
fn store_for(command: &'static str, index: Option<String>, installs: bool) -> kition_kits::cli::mcp::Store {
    let source = Source::choose(index.as_deref());
    // A person who names the index means what it lists, whatever the desktop app wants.
    let follows_app = index.is_none();
    let store = kit::store().map(|store| {
        let resources = commands::resources::of(&store);
        (store, resources)
    });
    // One for the kits being installed and for what the running ones ask for.
    let resources = store.as_ref().ok().map(|(_, resources)| resources.fetches().clone());
    let kits: Box<dyn FnOnce() -> _ + Send> = Box::new(move || match store {
        Ok((store, resources)) => supply::for_mcp(store, source, resources, installs, follows_app),
        Err(message) => {
            eprintln!("kition {command}: {message}");
            (Vec::new(), None)
        }
    });
    kition_kits::cli::mcp::Store { usage: MCP_STORE_USAGE, kits, resources }
}

fn mcp(args: Vec<String>) -> ExitCode {
    let taken = take_app(args).and_then(|(rest, app)| Ok((app, take_store_flags(rest)?)));
    let (app, (rest, index, installs)) = match taken {
        Ok(taken) => taken,
        Err(message) => return help::mistake(&["mcp"], message),
    };
    let used = app.zip(Home::from_env().ok()).map(|(app, home)| Arc::new(AppUse::new(&home, &app)));
    if let Some(used) = used.clone() {
        kition_kits::mcp::on_tool_call(move || used.note());
    }
    let relays = !rest.iter().any(|arg| arg == "--no-relay");
    let rest: Vec<String> = rest.into_iter().filter(|arg| arg != "--no-relay").collect();
    let mut own: Vec<&str> = Vec::new();
    if index.is_some() {
        own.push("--index");
    }
    if !installs {
        own.push("--no-install");
    }
    let store = store_for("mcp", index, installs);
    if relays && let Some(plan) = relay::Plan::read(&rest, &own) {
        return relay::run(plan, rest, store, used);
    }
    kition_kits::cli::mcp::main("kition mcp", rest.into_iter(), Some(store))
}

fn gateway_command(args: Vec<String>) -> ExitCode {
    let (rest, index, installs) = match take_store_flags(args) {
        Ok(taken) => taken,
        Err(message) => return help::mistake(&["gateway"], message),
    };
    let source = Source::choose(index.as_deref());
    gateway::run(rest, store_for("gateway", index, installs), source)
}

fn serve(args: Vec<String>) -> ExitCode {
    let resources = kit::store().ok().map(|store| commands::resources::of(&store).fetches().clone());
    let kits: Box<dyn FnOnce() -> _> = Box::new(|| kit::store().map(|store| supply::installed(&store)).unwrap_or_default());
    kition_kits::cli::serve::main("kition", args.into_iter(), Some(kition_kits::cli::serve::Store { kits, resources }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kition_cli::home::HOME_VARIABLE;
    use kition_cli::index::{DEFAULT_INDEX, INDEX_VARIABLE};
    use serde_json::Value;

    /// sdk.json registers the program, its variables and the default index; they are this
    /// program's.
    #[test]
    fn sdk_json_names_this_programs_variables() {
        let sdk: Value = serde_json::from_str(include_str!("../../../sdk.json")).unwrap();
        let cli = &sdk["binaries"]["cli"];
        assert_eq!(cli["name"], "kition");
        assert_eq!(cli["launcher"], kition_cli::launcher::LAUNCHER_VARIABLE);
        assert_eq!(cli["home"], HOME_VARIABLE);
        assert_eq!(cli["index"], INDEX_VARIABLE);
        assert_eq!(cli["defaultIndex"], DEFAULT_INDEX);
        assert_eq!(cli["registry"], kition_resources::registry::REGISTRY_VARIABLE);
        assert_eq!(cli["registries"], serde_json::json!(kition_resources::registry::DEFAULT_REGISTRIES));
    }

    /// `kition --version` is the SDK version: bump this crate's version with sdk.json's.
    #[test]
    fn the_version_is_the_sdks() {
        let sdk: Value = serde_json::from_str(include_str!("../../../sdk.json")).unwrap();
        assert_eq!(sdk["version"], VERSION, "set crates/kition-cli/Cargo.toml version to sdk.json's");
    }
}
