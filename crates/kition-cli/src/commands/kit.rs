//! `kition kit <command>`: the kit store and the kit index.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use kition_cli::editors::Editors;
use kition_cli::home::Home;
use kition_cli::host_pins::{HostPins, install_command};
use kition_cli::index::{self, Freshness, INDEX_VARIABLE, IndexKit, Loaded, Source};
use kition_cli::store::{Held, Outcome, Store, StoredKit};
use kition_resources::registry::{self, Registries};
use semver::Version;
use serde_json::{Value, json};

use super::progress::Progress;
use super::{Args, help};

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("kition: {message}");
    ExitCode::FAILURE
}

pub fn store() -> Result<Store, String> {
    Ok(Store::new(Home::from_env()?))
}

/// A kit's short name: `note` for `note` and for `kit.note`.
fn short(name: &str) -> &str {
    name.strip_prefix("kit.").unwrap_or(name)
}

/// `<kit>` or `<kit>@<version>`.
pub fn kit_and_version(text: &str) -> Result<(String, Option<Version>), String> {
    match text.split_once('@') {
        Some((name, version)) => {
            let version = Version::parse(version.trim_start_matches('v')).map_err(|_| format!("`{version}` is not a version, for example 0.1.0"))?;
            Ok((name.to_owned(), Some(version)))
        }
        None => Ok((text.to_owned(), None)),
    }
}

/// `kition kit <args>`.
pub fn run(args: &[String]) -> ExitCode {
    let Some(command) = args.first().map(String::as_str) else { return help::print(&["kit"]) };
    if matches!(command, "--help" | "-h" | "help") {
        return help::print(&["kit"]);
    }
    let (switches, valued): (&[&'static str], &[&'static str]) = match command {
        "list" | "info" => (&["--json"], &["--index"]),
        "install" => (&["--all"], &["--index", "--progress"]),
        "upgrade" => (&[], &["--index", "--progress"]),
        "remove" | "add" => (&[], &[]),
        "pack" => (&[], &["--out"]),
        "export" => (&[], &["--out", "--index"]),
        other if other.starts_with('-') => {
            return help::mistake(&["kit"], format!("{other} goes after the kit command (kition kit <command> {other})"));
        }
        other => return help::unknown(&["kit"], other),
    };
    let path = ["kit", command];
    let rest = &args[1..];
    if super::asks_help(rest) {
        return help::print(&path);
    }
    let args = match Args::parse(rest, switches, valued) {
        Ok(args) => args,
        Err(message) => return help::mistake(&path, message),
    };
    match args.value("--progress") {
        None => {}
        Some("json") => super::progress::report_json(),
        Some(_) => return help::mistake(&path, "--progress takes json: one JSON line per download on stderr"),
    }
    let store = match store() {
        Ok(store) => store,
        Err(message) => return fail(message),
    };
    let source = Source::choose(args.value("--index"));
    // A person who names the index means what it lists, whatever Kition Desktop wants.
    let app = || if args.value("--index").is_none() { HostPins::runnable(store.home()) } else { None };
    let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
    match (command, words.as_slice()) {
        ("list", []) => list(&store, &source, app().as_ref(), args.has("--json")),
        ("install", targets) => install(&store, &source, app().as_ref(), targets, args.has("--all")),
        ("upgrade", []) => upgrade(&store, &source, app().as_ref(), None),
        ("upgrade", [name]) => upgrade(&store, &source, app().as_ref(), Some(short(name))),
        ("remove", names) if !names.is_empty() => remove(&store, names),
        ("info", [name]) => info(&store, &source, short(name), args.has("--json")),
        ("add", [path]) => add(&store, Path::new(path)),
        ("pack", [name]) => pack(&store, short(name), args.value("--out").map_or_else(|| PathBuf::from("."), PathBuf::from)),
        ("export", kits) if !kits.is_empty() => match args.value("--out") {
            Some(out) => export(&store, &source, kits, Path::new(out)),
            None => help::mistake(&path, "--out names the folder to write"),
        },
        ("remove" | "info" | "pack" | "export", []) => help::mistake(&path, "name a kit"),
        ("add", []) => help::mistake(&path, "name a kit archive, a folder holding kit.json, or a kit executable"),
        (_, extra) => help::mistake(&path, format!("too many arguments: {}", extra.join(" "))),
    }
}

fn read_index(store: &Store, source: &Source) -> Result<Loaded, String> {
    let loaded = index::load(store.home(), source, Freshness::Now)?;
    if let Some(why) = &loaded.stale {
        eprintln!("kition: {why}; using the kit index as last read");
    }
    Ok(loaded)
}

fn list(store: &Store, source: &Source, app: Option<&HostPins>, json: bool) -> ExitCode {
    let loaded = index::load(store.home(), source, Freshness::Now);
    let platform = kition_cli::home::platform();
    let stored = store.list();
    let mut names: Vec<String> = stored.iter().map(|kit| kit.name.clone()).collect();
    if let Ok(loaded) = &loaded {
        names.extend(loaded.index.kits.keys().cloned());
    }
    if let Some(app) = app {
        names.extend(app.index.kits.keys().cloned());
    }
    names.sort();
    names.dedup();
    let rows: Vec<Value> = names
        .iter()
        .map(|name| {
            let in_index = loaded.as_ref().ok().and_then(|loaded| loaded.index.kits.get(name));
            let listed = in_index.or_else(|| app.and_then(|app| app.index.kits.get(name)));
            let wanted = app.and_then(|app| app.wanted(name));
            let held = stored.iter().find(|kit| &kit.name == name);
            let in_use = held.and_then(|kit| kit.in_use());
            let manifest: Value = in_use.and_then(|installed| serde_json::from_str(&installed.manifest).ok()).unwrap_or(Value::Null);
            let latest = in_index.and_then(|kit| Store::choose(name, kit, None, &platform).ok());
            let state = match in_use {
                Some(_) => "downloaded",
                None if latest.is_some() || wanted.is_some() => "available",
                None => "unavailable",
            };
            let extensions: Vec<String> = match listed {
                Some(kit) => kit.extensions.clone(),
                None => manifest_extensions(in_use.map(|installed| installed.manifest.as_str()).unwrap_or_default()),
            };
            json!({
                "name": name,
                "id": listed.map(|kit| kit.id.clone()).or_else(|| manifest["id"].as_str().map(str::to_owned)),
                "displayName": listed.map(|kit| kit.name.clone()).or_else(|| manifest["name"].as_str().map(str::to_owned)),
                "extensions": extensions,
                "state": state,
                "wanted": wanted.as_ref().map(Version::to_string),
                "installed": held.map(|kit| kit.versions.iter().map(|installed| installed.version.to_string()).collect::<Vec<_>>()).unwrap_or_default(),
                "inUse": in_use.map(|installed| installed.version.to_string()),
                "pinned": held.and_then(|kit| kit.pinned.as_ref()).map(Version::to_string),
                "executable": in_use.map(|installed| installed.executable.display().to_string()),
                "latest": latest.as_ref().map(Version::to_string),
                "upgrade": wanted.is_none() && matches!((in_use, &latest), (Some(installed), Some(latest)) if &installed.version < latest),
                "inIndex": in_index.is_some(),
                "editor": editor_state(store, loaded.as_ref().ok(), name, in_use.map(|installed| &installed.version)),
            })
        })
        .collect();
    let index_state = match &loaded {
        Ok(loaded) => json!({ "location": loaded.location, "read": true, "stale": loaded.stale }),
        Err(error) => json!({ "location": source.shown(), "read": false, "error": error }),
    };
    if json {
        let app = app.map(|app| json!({ "name": app.host, "version": app.version }));
        let home = store.home().root().display().to_string();
        let answer = json!({ "home": home, "platform": platform, "index": index_state, "host": app, "kits": rows });
        println!("{}", serde_json::to_string_pretty(&answer).unwrap_or_default());
        return ExitCode::SUCCESS;
    }
    match &loaded {
        Ok(Loaded { stale: Some(why), .. }) => eprintln!("kition: {why}; showing the kit index as last read"),
        Err(error) => match app {
            Some(app) => eprintln!("kition: {error}; showing the installed kits and those of {}", app.host),
            None => eprintln!("kition: {error}; showing the installed kits only"),
        },
        _ => {}
    }
    if rows.is_empty() {
        println!("no kits: the index lists none and none is installed in {}", store.home().kits().display());
        return ExitCode::SUCCESS;
    }
    let text = |value: &Value| value.as_str().unwrap_or("-").to_owned();
    let mut table = vec![["KIT".to_owned(), "NAME".to_owned(), "INSTALLED".to_owned(), "EDITOR".to_owned(), "LATEST".to_owned(), "FILES".to_owned()]];
    for row in &rows {
        let mut installed = if row["state"] == "unavailable" { "unavailable".to_owned() } else { text(&row["inUse"]) };
        let newer = |a: &Value, b: &Value| match (a.as_str().map(Version::parse), b.as_str().map(Version::parse)) {
            (Some(Ok(a)), Some(Ok(b))) => a > b,
            _ => false,
        };
        if let Some(app) = app.filter(|_| !row["wanted"].is_null()) {
            // Kition Desktop and kition use one version of these.
            installed = if row["inUse"].is_null() { "available".to_owned() } else { format!("downloaded {installed}") };
            if !row["pinned"].is_null() && row["pinned"] == row["inUse"] {
                let other = if row["pinned"] == row["wanted"] { String::new() } else { format!("; {} wants {}", app.host, text(&row["wanted"])) };
                installed.push_str(&format!(" (pinned by you{other})"));
            }
        } else if !row["pinned"].is_null() && row["pinned"] == row["inUse"] {
            installed.push_str(" (pinned)");
        } else if row["upgrade"] == true {
            installed.push_str(" (upgrade)");
        } else if newer(&row["inUse"], &row["latest"]) {
            installed.push_str(" (newer than the index)");
        }
        // The app has the editor of each of its kits inside it, at the version it wants and no other.
        let has_it = !row["wanted"].is_null() && (row["inUse"].is_null() || row["inUse"] == row["wanted"]);
        let editor = match app.filter(|_| has_it && row["editor"]["inUse"] != true) {
            Some(app) => format!("in {}", app.host),
            None => editor_text(&row["editor"]),
        };
        let files: Vec<String> =
            row["extensions"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|extension| format!(".{extension}")).collect();
        table.push([text(&row["name"]), text(&row["displayName"]), installed, editor, text(&row["latest"]), files.join(" ")]);
    }
    let widths: Vec<usize> = (0..6).map(|column| table.iter().map(|row| row[column].chars().count()).max().unwrap_or(0)).collect();
    for row in &table {
        let line: Vec<String> = row.iter().zip(&widths).map(|(cell, width)| format!("{cell:<width$}")).collect();
        println!("{}", line.join("  ").trim_end());
    }
    if stored.is_empty() {
        let folder = store.home().kits().display().to_string();
        match app {
            _ if !rows.iter().any(|row| row["state"] == "available") => {
                eprintln!("kition: no kit is installed in {folder}, and none of these runs on this machine ({platform}) with this kition.")
            }
            Some(app) => eprintln!(
                "kition: no kit is downloaded in {folder} yet; `kition mcp` downloads each one the first time a file of it is opened, at the version {} uses.",
                app.host
            ),
            // A person who has Kition Desktop looks for the app's kits here.
            None => eprintln!(
                "kition: no kit is installed in {folder} yet; `kition mcp` installs each one the first time a file of it is opened. The kits inside Kition Desktop are the app's own and are not listed here."
            ),
        }
    }
    ExitCode::SUCCESS
}

/// Whether the editor package of the version of `name` in use (`in_use`) is installed:
/// `{ installed: [versions], inUse: bool, available: bool }`, `available` saying whether the kit
/// index lists one for that version (`null` when no version is in use or the index could not be read).
fn editor_state(store: &Store, loaded: Option<&Loaded>, name: &str, in_use: Option<&Version>) -> Value {
    let editors = Editors::new(store.clone());
    let installed: Vec<String> = editors.installed(name).iter().map(|editor| editor.version.to_string()).collect();
    let available = loaded.zip(in_use).map(|(loaded, version)| loaded.index.kits.get(name).is_some_and(|kit| lists_editor(kit, version)));
    json!({
        "installed": installed,
        "inUse": in_use.is_some_and(|version| installed.contains(&version.to_string())),
        "available": available,
    })
}

/// The EDITOR column: the version in use's editor `installed`, `missing` (the index has one),
/// `none` (it has none), `-` (no version in use).
fn editor_text(editor: &Value) -> String {
    if editor["inUse"] == true {
        "installed".to_owned()
    } else if editor["available"] == false {
        "none".to_owned()
    } else if editor["available"] == true {
        "missing".to_owned()
    } else {
        "-".to_owned()
    }
}

/// Whether the kit index lists an editor package for `version` of `kit`.
fn lists_editor(kit: &IndexKit, version: &Version) -> bool {
    kit.versions.get(&version.to_string()).is_some_and(|entry| entry.ui.is_some())
}

/// Installs the editor package of the kit `held` at `version` when it is not here and the index lists
/// one; says what happened.
fn install_editor(store: &Store, held: &Held, loaded: &Loaded, version: &Version) -> Result<(), String> {
    let (name, editors) = (held.name(), Editors::new(store.clone()));
    if editors.find(name, version).is_some() {
        return Ok(());
    }
    if !loaded.index.kits.get(name).is_some_and(|kit| lists_editor(kit, version)) {
        println!("the kit index lists no editor package for {name} {version}: kition gateway cannot show its editor");
        return Ok(());
    }
    let mut progress = Progress::new(&format!("{name} editor"));
    let outcome = editors.install_held(held, loaded, version, &mut |done, total| progress.update(done, total));
    progress.finish();
    match outcome.map_err(|why| format!("the editor of {name} {version}: {why}"))? {
        Outcome::Installed(_) => println!("installed the editor of {name} {version}"),
        Outcome::Present(_) => {}
    }
    Ok(())
}

/// The extensions a kit.json's edit formats open.
fn manifest_extensions(manifest: &str) -> Vec<String> {
    kition_kits::KitDefinition::from_manifest_text(manifest)
        .map(|kit| kit.extensions.iter().map(|extension| (*extension).to_owned()).collect())
        .unwrap_or_default()
}

/// The version of the kit `name` that Kition Desktop (`app`) uses, when that is what is to be installed: no
/// `version` is given, or that one.
fn apps_version(app: Option<&HostPins>, name: &str, version: Option<&Version>) -> Option<Version> {
    app?.wanted(short(name)).filter(|wanted| version.is_none_or(|version| version == wanted))
}

/// `app`: what Kition Desktop wants of the kits, and a kit named without a version is installed at.
fn install(store: &Store, source: &Source, app: Option<&HostPins>, targets: &[&str], all: bool) -> ExitCode {
    let path = ["kit", "install"];
    if all && !targets.is_empty() {
        return help::mistake(&path, "--all installs every kit: name no kit with it");
    }
    if !all && targets.is_empty() {
        return help::mistake(&path, "name a kit (kition kit list shows them), or --all");
    }
    let mut wanted = Vec::new();
    for target in targets {
        match kit_and_version(target) {
            Ok(parsed) => wanted.push(parsed),
            Err(message) => return help::mistake(&path, message),
        }
    }
    let loaded = match read_index(store, source) {
        Ok(loaded) => Some(loaded),
        // Those of the app do not need the index; each of the others fails by itself.
        Err(error) if !all && wanted.iter().any(|(name, version)| apps_version(app, name, version.as_ref()).is_some()) => {
            eprintln!("kition: {error}; installing what Kition Desktop uses");
            None
        }
        Err(error) => return fail(format!("{error}\nthe kit index is needed to install a kit ({INDEX_VARIABLE} or --index name another)")),
    };
    if let Some(loaded) = loaded.as_ref().filter(|_| all) {
        let platform = kition_cli::home::platform();
        for (name, kit) in &loaded.index.kits {
            match Store::choose(name, kit, None, &platform) {
                Ok(_) => wanted.push((name.clone(), None)),
                Err(why) => eprintln!("kition: skipped {name}: {why}"),
            }
        }
        if wanted.is_empty() {
            println!("the kit index has no kit this machine ({platform}) can run");
            return ExitCode::SUCCESS;
        }
    }
    let mut failed = Vec::new();
    for (name, version) in &wanted {
        if let Err(message) = install_one(store, loaded.as_ref(), app, name, version.as_ref()) {
            eprintln!("kition: {message}");
            failed.push(name.as_str());
        }
    }
    if failed.is_empty() {
        return ExitCode::SUCCESS;
    }
    if wanted.len() > 1 {
        eprintln!("kition: {} of {} kits failed: {}", failed.len(), wanted.len(), failed.join(", "));
    }
    ExitCode::FAILURE
}

/// The newest version of `name` installed here and the one `kit` offers this machine (its newest,
/// or Kition Desktop's), when the installed one is newer (the index went back to an older number, or the
/// kit came by `kit add`): installing or upgrading without a version then leaves the kit as it is.
fn ahead(store: &Store, name: &str, kit: &IndexKit, wanted: Option<&Version>) -> Option<(Version, Version)> {
    let held = store.kit(name)?.versions.first()?.version.clone();
    let offered = Store::choose(name, kit, wanted, &kition_cli::home::platform()).ok()?;
    (held > offered).then_some((held, offered))
}

/// Says that this command waits for another program that changes the kit `name`.
fn waiting(name: &str) {
    eprintln!("kition: another program is installing {name}: waiting for it");
}

/// The kit `name` held while this command changes it ([`Store::hold`]).
fn hold(store: &Store, name: &str) -> Result<Held, String> {
    store.hold(name, &mut || waiting(name))
}

/// Installs the kit `name` from the index `read` at `version`, which pins it; without one, at the
/// version Kition Desktop (`app`) uses, else the index's newest. The version the app uses comes from its
/// own list when the index has it not.
fn install_one(store: &Store, read: Option<&Loaded>, app: Option<&HostPins>, name: &str, version: Option<&Version>) -> Result<(), String> {
    let apps = app.zip(apps_version(app, name, version));
    let own = apps.as_ref().and_then(|(app, wanted)| app.stands_in(read, short(name), wanted));
    let needed = || format!("{name}: the kit index is needed to install it ({INDEX_VARIABLE} or --index name another)");
    let loaded = own.as_ref().or(read).ok_or_else(needed)?;
    let wanted = version.or(apps.as_ref().map(|(_, wanted)| wanted));
    let (name, kit) = Store::listed(loaded, name)?;
    let held = hold(store, name)?;
    if version.is_none()
        && let Some((newer, offered)) = ahead(store, name, kit, wanted)
    {
        held.pin(None)?;
        let than = apps.as_ref().map_or_else(|| "the kit index's newest".to_owned(), |(app, _)| format!("the one {} uses", app.host));
        println!(
            "{name} {newer} is installed, newer than {than}, {offered}: it stays in use (`kition kit install {name}@{offered}` installs that one)"
        );
        return Ok(());
    }
    let mut progress = Progress::new(name);
    let installed = held.install(loaded, wanted, &mut |done, total| progress.update(done, total));
    progress.finish();
    let outcome = installed?;
    held.pin(version)?;
    match outcome {
        Outcome::Installed(installed) => println!("installed {name} {installed}"),
        Outcome::Present(installed) => println!("{name} {installed} is installed already"),
    }
    if let Some(in_use) = held.kit().and_then(|kit| kit.in_use().cloned()) {
        println!("{name} {} is in use{}: {}", in_use.version, if version.is_some() { " (pinned)" } else { "" }, in_use.folder.display());
        if version.is_some() {
            let another = match apps_version(app, name, None).and(app) {
                Some(app) => format!("{} wants another", app.host),
                None => "the kit index has a newer one".to_owned(),
            };
            println!("{name} stays at {} also when {another}, until `kition kit install {name}`", in_use.version);
        }
        super::resources::with_kit(store, &loaded.registries, name, &in_use.folder);
        // The app has the editors itself, and lists none.
        if own.is_none() {
            install_editor(store, &held, loaded, &in_use.version)?;
        }
    }
    Ok(())
}

/// What keeps `kit` from being upgraded: Kition Desktop (`app`) wants `wanted` of it, and brings the next
/// version itself.
fn stays(kit: &StoredKit, app: &HostPins, wanted: &Version) -> String {
    let (name, host) = (&kit.name, &app.host);
    let Some(used) = kit.in_use().map(|installed| &installed.version) else { return format!("{name} stays as it is") };
    let pinned = if kit.chosen().is_some() { " (pinned)" } else { "" };
    if used != wanted {
        return format!("{name} stays at {used}{pinned}: {host} wants {wanted}, which `{}` installs", install_command(kit, wanted));
    }
    // The next version of the app does not move a pinned one.
    let then = if pinned.is_empty() { String::new() } else { format!(", then run `kition kit install {name}`") };
    format!("{name} stays at {used}{pinned}: {host} uses it. Update {host} to upgrade it{then}")
}

/// The command that installs the editor of the version of `kit` in use. A version a person pinned is named:
/// without one another may be in use afterwards. No other is, for naming it pins it.
pub fn editor_command(kit: &StoredKit) -> String {
    let version = kit.chosen().map(|chosen| format!("@{chosen}")).unwrap_or_default();
    format!("kition kit install {}{version}", kit.name)
}

/// Upgrades the kits installed, or `only` one, but for those Kition Desktop (`app`) uses.
fn upgrade(store: &Store, source: &Source, app: Option<&HostPins>, only: Option<&str>) -> ExitCode {
    let installed = store.list();
    if let Some(name) = only
        && !installed.iter().any(|kit| kit.name == name)
    {
        return fail(format!("{name} is not installed: install it with `kition kit install {name}`"));
    }
    if installed.is_empty() {
        println!("no kit is installed");
        return ExitCode::SUCCESS;
    }
    let mut moving = Vec::new();
    for kit in installed.iter().filter(|kit| only.is_none_or(|name| name == kit.name)) {
        match app.and_then(|app| Some((app, app.wanted(&kit.name)?))) {
            Some((app, wanted)) => println!("{}", stays(kit, app, &wanted)),
            None => moving.push(kit),
        }
    }
    if moving.is_empty() {
        return ExitCode::SUCCESS;
    }
    let loaded = match read_index(store, source) {
        Ok(loaded) => loaded,
        Err(error) => return fail(error),
    };
    let mut failed = false;
    for kit in moving {
        if let Err(message) = upgrade_one(store, &loaded, &kit.name, only.is_some()) {
            eprintln!("kition: {}: {message}", kit.name);
            if let Some(in_use) = store.kit(&kit.name).and_then(|kit| kit.in_use().cloned()) {
                eprintln!("kition: {} {} stays in use", kit.name, in_use.version);
            }
            failed = true;
        }
    }
    if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}

/// Moves the kit `name` to the newest version of the index this machine can run: its editor, then its
/// program, which is the version in use from the moment it is in the store. The older versions go only
/// when both are there, so whichever fails, the version in use keeps its program and its editor. A kit
/// that has an editor here moves to no version without one, one added here newer than the index's
/// among them, and keeps the editor of an older version while the one in use has none. The kit is held
/// meanwhile, and what is decided from the store is read under that. `asked`: the person named it, so
/// a pin does not keep it.
fn upgrade_one(store: &Store, loaded: &Loaded, name: &str, asked: bool) -> Result<(), String> {
    let held = hold(store, name)?;
    let Some(kit) = held.kit() else { return Err("it was removed meanwhile".to_owned()) };
    if !asked && let Some(pinned) = kit.pinned.as_ref().filter(|pinned| kit.versions.iter().any(|installed| &installed.version == *pinned)) {
        println!("{name} stays at {pinned} (pinned): `kition kit upgrade {name}` moves it");
        return Ok(());
    }
    let Some((_, listed)) = loaded.index.kit(name) else {
        println!("{name} is not in the kit index: left as it is");
        return Ok(());
    };
    let before = kit.in_use().map(|installed| installed.version.clone());
    let ahead = ahead(store, name, listed, None);
    // The version in use once nothing is pinned.
    let now = match &ahead {
        Some((newer, _)) => newer.clone(),
        None => Store::choose(name, listed, None, &kition_cli::home::platform())?,
    };
    let editors = Editors::new(store.clone());
    let has_editor = !editors.installed(name).is_empty();
    if has_editor && editors.find(name, &now).is_none() && !lists_editor(listed, &now) {
        if before.as_ref() == Some(&now) {
            println!("{name} {now} is the newest, and has no editor: left as it is, with the older editor installed here");
            return Ok(());
        }
        let alone = if ahead.is_some() { format!("uses the {now} installed here") } else { "installs the program alone".to_owned() };
        let version = if ahead.is_some() { String::new() } else { format!("@{now}") };
        return Err(format!(
            "the kit index lists no editor for {now}, and the one installed here is for the version in use (`kition kit install {name}{version}` {alone})"
        ));
    }
    if ahead.is_none() || has_editor {
        install_editor(store, &held, loaded, &now)?;
    }
    if let Some((newer, offered)) = ahead {
        held.pin(None)?;
        println!("{name} {newer} is newer than the kit index's newest, {offered}: left as it is");
        return Ok(());
    }
    let mut progress = Progress::new(name);
    let installed = held.install(loaded, Some(&now), &mut |done, total| progress.update(done, total));
    progress.finish();
    installed?;
    held.pin(None)?;
    let in_use = held.kit().and_then(|kit| kit.in_use().cloned()).ok_or("it was removed meanwhile")?;
    super::resources::with_kit(store, &loaded.registries, name, &in_use.folder);
    let removed = held.prune();
    editors.prune(&held, Some(&in_use.version));
    match &before {
        Some(before) if before == &now => println!("{name} {now} is the newest"),
        Some(before) => println!("upgraded {name} {before} -> {now}"),
        None => println!("installed {name} {now}"),
    }
    if !removed.is_empty() {
        let removed: Vec<String> = removed.iter().map(Version::to_string).collect();
        println!("removed {name} {}", removed.join(", "));
    }
    Ok(())
}

fn remove(store: &Store, names: &[&str]) -> ExitCode {
    let mut failed = false;
    for name in names {
        match store.remove_waiting(short(name), &mut || waiting(short(name))) {
            Ok(versions) => {
                let versions: Vec<String> = versions.iter().map(Version::to_string).collect();
                println!("removed {} {} (including any editors and version pin)", short(name), versions.join(", "));
            }
            Err(message) => {
                eprintln!("kition: {message}");
                failed = true;
            }
        }
    }
    if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}

fn info(store: &Store, source: &Source, name: &str, json: bool) -> ExitCode {
    let loaded = index::load(store.home(), source, Freshness::Now);
    let platform = kition_cli::home::platform();
    let listed = loaded.as_ref().ok().and_then(|loaded| loaded.index.kits.get(name));
    let held = store.kit(name);
    if listed.is_none() && held.is_none() {
        let known = match &loaded {
            Ok(loaded) => format!("the kit index lists {}", loaded.index.kits.keys().cloned().collect::<Vec<_>>().join(", ")),
            Err(error) => format!("the kit index cannot be read ({error})"),
        };
        return fail(format!("no kit named `{name}` is installed, and {known}"));
    }
    if !json {
        match &loaded {
            Ok(Loaded { stale: Some(why), .. }) => eprintln!("kition: {why}; showing the kit index as last read"),
            Err(error) => eprintln!("kition: {error}; showing the installed kit only"),
            _ => {}
        }
    }
    let in_use = held.as_ref().and_then(|kit| kit.in_use());
    let manifest: Value = in_use.and_then(|installed| serde_json::from_str(&installed.manifest).ok()).unwrap_or(Value::Null);
    let definition = in_use.and_then(|installed| kition_kits::KitDefinition::from_manifest_text(&installed.manifest).ok());
    let available: Vec<Value> = listed
        .map(|kit| {
            kit.versions()
                .iter()
                .map(|(version, entry)| {
                    json!({
                        "version": version.to_string(),
                        "protocol": entry.protocol,
                        "platforms": entry.platforms.keys().collect::<Vec<_>>(),
                        "runsHere": entry.protocol == kition_cli::protocol() && entry.platforms.contains_key(&platform),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let answer = json!({
        "name": name,
        "id": listed.map(|kit| kit.id.clone()).or_else(|| manifest["id"].as_str().map(str::to_owned)),
        "displayName": listed.map(|kit| kit.name.clone()).or_else(|| manifest["name"].as_str().map(str::to_owned)),
        "extensions": listed.map_or_else(|| manifest_extensions(in_use.map(|installed| installed.manifest.as_str()).unwrap_or_default()), |kit| kit.extensions.clone()),
        "installed": held.as_ref().map(|kit| kit.versions.iter().map(|installed| installed.version.to_string()).collect::<Vec<_>>()).unwrap_or_default(),
        "inUse": in_use.map(|installed| installed.version.to_string()),
        "pinned": held.as_ref().and_then(|kit| kit.pinned.as_ref()).map(Version::to_string),
        "available": available,
        "latest": listed.and_then(|kit| Store::choose(name, kit, None, &platform).ok()).map(|version| version.to_string()),
        "folder": in_use.map(|installed| installed.folder.display().to_string()),
        "executable": in_use.map(|installed| installed.executable.display().to_string()),
        "protocol": in_use.and_then(|installed| installed.protocol.clone()),
        "agent": definition.map(|kit| json!({ "prefix": kit.agent.prefix, "tools": kition_kits::tools::tool_names(kit) })),
        "editor": editor_state(store, loaded.as_ref().ok(), name, in_use.map(|installed| &installed.version)),
        "platform": platform,
    });
    if json {
        println!("{}", serde_json::to_string_pretty(&answer).unwrap_or_default());
        return ExitCode::SUCCESS;
    }
    let text = |value: &Value| value.as_str().map_or_else(|| "-".to_owned(), str::to_owned);
    let joined = |value: &Value, prefix: &str| {
        let items: Vec<String> = value.as_array().into_iter().flatten().filter_map(Value::as_str).map(|item| format!("{prefix}{item}")).collect();
        if items.is_empty() { "-".to_owned() } else { items.join(" ") }
    };
    println!("{} ({}): {}", name, text(&answer["id"]), text(&answer["displayName"]));
    println!("files:       {}", joined(&answer["extensions"], "."));
    let installed: Vec<String> = answer["installed"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|version| {
            let mut shown = version.to_owned();
            if answer["inUse"] == version {
                shown.push_str(if answer["pinned"] == version { " (in use, pinned)" } else { " (in use)" });
            }
            shown
        })
        .collect();
    println!("installed:   {}", if installed.is_empty() { "-".to_owned() } else { installed.join(", ") });
    let in_index: Vec<String> = available
        .iter()
        .map(|entry| {
            let version = text(&entry["version"]);
            if entry["runsHere"] == true { version } else { format!("{version} (not for here: {})", text(&entry["protocol"])) }
        })
        .collect();
    let in_index = if listed.is_none() { "- (not in the kit index)".to_owned() } else { in_index.join(", ") };
    println!("in index:    {in_index}");
    println!("newest here: {}", text(&answer["latest"]));
    println!("folder:      {}", text(&answer["folder"]));
    println!("executable:  {}", text(&answer["executable"]));
    println!("protocol:    {}", text(&answer["protocol"]));
    let editor = match editor_text(&answer["editor"]).as_str() {
        "installed" => "installed (kition gateway shows it)".to_owned(),
        "missing" => format!("not installed: {}", held.as_ref().map(editor_command).unwrap_or_default()),
        "none" => "none in the kit index for this version".to_owned(),
        _ => "-".to_owned(),
    };
    println!("editor:      {editor}");
    match definition {
        Some(kit) => {
            println!("agent:       prefix {}", kit.agent.prefix);
            println!("tools:       {}", kition_kits::tools::tool_names(kit).join(" "));
        }
        None => println!("agent:       - (install it to see its tools: kition kit install {name})"),
    }
    ExitCode::SUCCESS
}

fn add(store: &Store, path: &Path) -> ExitCode {
    let registries: Registries = registry::configured();
    match store.add_waiting(path, &mut waiting) {
        Ok((name, outcome)) => {
            match outcome {
                Outcome::Installed(version) => println!("added {name} {version}"),
                Outcome::Present(version) => {
                    println!("{name} {version} is installed already: left as it is (`kition kit remove {name}` first to replace it)")
                }
            }
            if let Some(in_use) = store.kit(&name).and_then(|kit| kit.in_use().cloned()) {
                println!("{name} {} is in use: {}", in_use.version, in_use.folder.display());
                super::resources::with_kit(store, &registries, &name, &in_use.folder);
            }
            ExitCode::SUCCESS
        }
        Err(message) => fail(message),
    }
}

/// `kition kit export`: the editors of `kits` as a web server serves them to `KitionEmbed`: a folder
/// `<kit>-ui/` each, and the files they share once in `resources/`, where the embed looks for them.
fn export(store: &Store, source: &Source, kits: &[&str], out: &Path) -> ExitCode {
    let loaded = match read_index(store, source) {
        Ok(loaded) => loaded,
        Err(error) => return fail(error),
    };
    let one = |kit: &str| -> Result<(), String> {
        let (name, version) = kit_and_version(kit)?;
        let name = short(&name).to_owned();
        let editors = Editors::new(store.clone());
        let version = version
            .or_else(|| editors.version_for(&name))
            .or_else(|| {
                let (_, listed) = loaded.index.kit(&name)?;
                let ours = kition_cli::protocol();
                listed.versions().into_iter().find(|(_, entry)| entry.protocol == ours && entry.ui.is_some()).map(|(version, _)| version)
            })
            .ok_or_else(|| format!("no version of {name} is installed or in the kit index"))?;
        if editors.find(&name, &version).is_none() {
            install_editor(store, &hold(store, &name)?, &loaded, &version)?;
        }
        let editor = editors.find(&name, &version).ok_or_else(|| format!("{name} {version} has no editor package"))?;
        // Written beside its place and then moved there: a server never sees half of one.
        let (target, part) = (out.join(format!("{name}-ui")), out.join(format!(".{name}-ui-{}", std::process::id())));
        if target.exists() {
            return Err(format!("{} is there already: remove it, or export to another folder", target.display()));
        }
        let written = copy_folder(&editor.root, &part).and_then(|()| match kition_resources::Lock::beside(&editor.root)? {
            Some(lock) => super::resources::copy_to(store, &loaded.registries, &lock, &out.join(kition_cli::resources::OWN_FOLDER)),
            None => Ok(()),
        });
        let placed = written.and_then(|()| std::fs::rename(&part, &target).map_err(|error| format!("cannot write {}: {error}", target.display())));
        if placed.is_err() {
            let _ = std::fs::remove_dir_all(&part);
        }
        placed.map(|()| println!("wrote {} ({name} {version})", target.display()))
    };
    let mut failed = false;
    for kit in kits {
        if let Err(why) = one(kit) {
            eprintln!("kition: {kit}: {why}");
            failed = true;
        }
    }
    if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}

/// Copies the files of the folder `from` into the new folder `to`.
fn copy_folder(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|error| format!("cannot write {}: {error}", to.display()))?;
    for entry in std::fs::read_dir(from).map_err(|error| format!("cannot read {}: {error}", from.display()))? {
        let entry = entry.map_err(|error| error.to_string())?;
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        if source.is_dir() {
            copy_folder(&source, &target)?;
        } else {
            std::fs::copy(&source, &target).map_err(|error| format!("cannot copy {}: {error}", source.display()))?;
        }
    }
    Ok(())
}

fn pack(store: &Store, name: &str, out: PathBuf) -> ExitCode {
    match store.pack(name, &out) {
        Ok(file) => {
            let size = std::fs::metadata(&file).map(|meta| meta.len()).unwrap_or(0);
            let shown = std::path::absolute(&file).unwrap_or(file);
            println!("wrote {} ({})", shown.display(), super::bytes(size));
            println!(
                "on another machine of this platform: kition kit add {}",
                super::shell_quote(&shown.file_name().unwrap_or_default().to_string_lossy())
            );
            ExitCode::SUCCESS
        }
        Err(message) => fail(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kit_may_name_its_version() {
        assert_eq!(kit_and_version("note").unwrap(), ("note".to_owned(), None));
        assert_eq!(kit_and_version("note@v0.1.0").unwrap().1, Some(Version::new(0, 1, 0)));
        assert!(kit_and_version("note@latest").is_err());
    }
}
