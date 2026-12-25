//! `kition resources <command>`: the files the kits bring that not every document needs (fonts,
//! recordings), kept once for all of them in the kition home (`kition_cli::resources`). They come by
//! themselves, with a kit or once a document needs them; these commands say what is there, get them
//! before the network is gone, and remove what no kit lists any more.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use kition_cli::resources::{KitLock, Resources, kit_locks};
use kition_cli::store::Store;
use kition_resources::registry::{self, Registries};
use kition_resources::{Lock, LockedFile};
use serde_json::{Value, json};

use super::{Args, bytes, help};

/// How long a command waits for one package of files.
const LIMIT: Duration = Duration::from_secs(600);

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("kition resources: {message}");
    ExitCode::FAILURE
}

/// The resources of `store`'s home, got from the registries this process is set to.
pub fn of(store: &Store) -> Resources {
    Resources::new(store.home(), registry::configured())
}

/// `kition resources <args>`.
pub fn run(args: &[String]) -> ExitCode {
    let Some((command, rest)) = args.split_first() else { return help::print(&["resources"]) };
    let switches: &[&'static str] = match command.as_str() {
        "--help" | "-h" | "help" => return help::print(&["resources"]),
        "list" => &["--json"],
        "fetch" => &["--all"],
        "clean" => &[],
        other => return help::unknown(&["resources"], other),
    };
    let path = ["resources", command.as_str()];
    if super::asks_help(rest) {
        return help::print(&path);
    }
    let args = match Args::parse(rest, switches, &[]) {
        Ok(args) => args,
        Err(message) => return help::mistake(&path, message),
    };
    let store = match super::kit::store() {
        Ok(store) => store,
        Err(message) => return fail(message),
    };
    let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
    match (command.as_str(), words.as_slice()) {
        ("list", []) => list(&store, args.has("--json")),
        ("fetch", []) if !args.has("--all") => help::mistake(&path, "name a kit, or --all for every kit installed"),
        ("fetch", kits) if kits.is_empty() || !args.has("--all") => fetch(&store, kits),
        ("clean", []) => clean(&store),
        _ => help::mistake(&path, format!("too many arguments: {}", words.join(" "))),
    }
}

/// The locks of the kits installed; one that cannot be read is said and left out.
fn locks(store: &Store) -> Vec<(String, Lock)> {
    kit_locks(store.home())
        .into_iter()
        .filter_map(|KitLock { kit, folder, lock }| match lock {
            Ok(lock) => Some((kit, lock)),
            Err(why) => {
                eprintln!("kition resources: {}: {why}", folder.display());
                None
            }
        })
        .collect()
}

/// The files of the home's folder: name and size. What is still being written is none of them.
fn held(store: &Store) -> Vec<(PathBuf, String, u64)> {
    let mut files: Vec<(PathBuf, String, u64)> = std::fs::read_dir(store.home().resources())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().ok().filter(std::fs::Metadata::is_file)?;
            (!name.starts_with('.')).then(|| (entry.path(), name, meta.len()))
        })
        .collect();
    files.sort();
    files
}

fn list(store: &Store, json: bool) -> ExitCode {
    let held = held(store);
    // One row for each file, however many kits list it, by what it is called and what it is.
    let mut rows: BTreeMap<(String, String), (u64, BTreeSet<String>)> = BTreeMap::new();
    for (kit, lock) in locks(store) {
        for file in lock.files {
            rows.entry((file.path.clone(), file.name())).or_insert_with(|| (file.size, BTreeSet::new())).1.insert(kit.clone());
        }
    }
    let listed: BTreeSet<String> = rows.keys().map(|(_, name)| name.clone()).collect();
    let here = |name: &str, size: u64| held.iter().any(|(_, held, length)| held == name && *length == size);
    let mut files: Vec<Value> = rows
        .iter()
        .map(|((path, name), (size, kits))| json!({ "path": path, "file": name, "size": size, "here": here(name, *size), "kits": kits }))
        .collect();
    for (_, name, size) in held.iter().filter(|(_, name, _)| !listed.contains(name)) {
        files.push(json!({ "path": null, "file": name, "size": size, "here": true, "kits": [] }));
    }
    let folder = store.home().resources();
    if json {
        println!("{}", serde_json::to_string_pretty(&json!({ "folder": folder.display().to_string(), "files": files })).unwrap_or_default());
        return ExitCode::SUCCESS;
    }
    if files.is_empty() {
        println!("no kit installed lists a resource, and {} has none", folder.display());
        return ExitCode::SUCCESS;
    }
    let mut table = vec![["RESOURCE".to_owned(), "SIZE".to_owned(), "HERE".to_owned(), "KITS".to_owned()]];
    for file in &files {
        let kits: Vec<&str> = file["kits"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        table.push([
            file["path"].as_str().or(file["file"].as_str()).unwrap_or_default().to_owned(),
            bytes(file["size"].as_u64().unwrap_or_default()),
            if file["here"] == true { "yes" } else { "no" }.to_owned(),
            if kits.is_empty() { "none (kition resources clean removes it)".to_owned() } else { kits.join(" ") },
        ]);
    }
    let widths: Vec<usize> = (0..4).map(|column| table.iter().map(|row| row[column].chars().count()).max().unwrap_or(0)).collect();
    for row in &table {
        let line: Vec<String> = row.iter().zip(&widths).map(|(cell, width)| format!("{cell:<width$}")).collect();
        println!("{}", line.join("  ").trim_end());
    }
    let total: u64 = held.iter().map(|(_, _, size)| size).sum();
    println!("{}: {} files, {}", folder.display(), held.len(), bytes(total));
    ExitCode::SUCCESS
}

/// `3 files (6.7 MB)`.
fn count(files: &[LockedFile]) -> String {
    let size = files.iter().map(|file| file.size).sum();
    format!("{} file{} ({})", files.len(), if files.len() == 1 { "" } else { "s" }, bytes(size))
}

fn fetch(store: &Store, kits: &[&str]) -> ExitCode {
    let locks = locks(store);
    let wanted: Vec<&str> = kits.iter().map(|kit| kit.strip_prefix("kit.").unwrap_or(kit)).collect();
    let installed = store.list();
    let mut failed = false;
    for kit in wanted.iter().filter(|kit| !installed.iter().any(|held| held.name == **kit) && !locks.iter().any(|(listing, _)| listing == *kit)) {
        eprintln!("kition resources: {kit} is not installed: install it with `kition kit install {kit}`");
        failed = true;
    }
    let resources = of(store);
    for (kit, lock) in locks.iter().filter(|(kit, _)| wanted.is_empty() || wanted.contains(&kit.as_str())) {
        let missing = resources.missing(lock, true);
        if missing.is_empty() {
            continue;
        }
        eprintln!("getting {} of {kit}", count(&missing));
        if let Err(why) = resources.bring(lock, &missing, LIMIT) {
            eprintln!("kition resources: {kit}: {why}");
            failed = true;
        }
    }
    if failed {
        return ExitCode::FAILURE;
    }
    println!(
        "every resource of {} is in {}",
        if wanted.is_empty() { "the kits installed".to_owned() } else { wanted.join(", ") },
        store.home().resources().display()
    );
    ExitCode::SUCCESS
}

fn clean(store: &Store) -> ExitCode {
    let mut listed = BTreeSet::new();
    for kit in kit_locks(store.home()) {
        match kit.lock {
            Ok(lock) => listed.extend(lock.files.iter().map(LockedFile::name)),
            // It may list any of them.
            Err(why) => return fail(format!("nothing removed: {}: {why}", kit.folder.display())),
        }
    }
    let (mut removed, mut size) = (0, 0);
    for (path, name, length) in held(store).into_iter().filter(|(_, name, _)| !listed.contains(name)) {
        match std::fs::remove_file(&path) {
            Ok(()) => (removed, size) = (removed + 1, size + length),
            Err(error) => return fail(format!("cannot remove {name}: {error}")),
        }
    }
    println!("removed {removed} file{} no installed kit lists ({})", if removed == 1 { "" } else { "s" }, bytes(size));
    ExitCode::SUCCESS
}

/// Copies every file `lock` lists into the folder `out`, getting those that are not here first.
pub fn copy_to(store: &Store, registries: &Registries, lock: &Lock, out: &Path) -> Result<(), String> {
    let resources = Resources::new(store.home(), registries.clone());
    resources.bring(lock, &resources.missing(lock, true), LIMIT)?;
    kition_resources::Folder::new(out).take(resources.fetches().folder(), lock).map(|_| ())
}

/// Gets what comes with the kit `name` installed in `folder`. One that cannot be had is said, and the
/// kit stays installed: it is tried again when a document needs it.
pub fn with_kit(store: &Store, registries: &Registries, name: &str, folder: &Path) {
    let lock = match Lock::beside(folder) {
        Ok(Some(lock)) => lock,
        Ok(None) => return,
        Err(why) => return eprintln!("kition: {name}: {why}"),
    };
    let resources = Resources::new(store.home(), registries.clone());
    let missing = resources.missing(&lock, false);
    if missing.is_empty() {
        return;
    }
    match resources.bring(&lock, &missing, LIMIT) {
        Ok(()) => println!("installed the resources of {name}: {}", count(&missing)),
        Err(why) => {
            eprintln!(
                "kition: some resources of {name} did not come: {why}; they are tried again when a document needs them, or with `kition resources fetch {name}`"
            )
        }
    }
}
