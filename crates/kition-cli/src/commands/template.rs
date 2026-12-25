//! `kition template new`: a new document from a template (`KitTemplates 1.0`), made by the kit's
//! headless executable through `template.instantiate` (Kit Process Protocol section 5.7) as a
//! host calls it (`kition-kit-host`). The kit is an installed one; the template and the new file
//! are files of one folder tree, which the kit is served as its workspace, with a handle for the
//! template (read), the new file (create: it never replaces a file) and the attachments package
//! (read). In a Kition workspace (the nearest folder above the new file that holds a `.kition/`
//! folder, not the command line's own home) the new document is settled into it
//! (`kition_kits::template_store`): its attachments go to `.kition/objects/`, one the workspace
//! holds already is neither copied nor missing, and the new file is the plain document. Elsewhere
//! what the kit wrote stays as it wrote it: the document, or a `kition-package/2` of the document
//! and the attachments it refers to. The result is printed as JSON.

use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use kition_cli::home::Home;
use kition_cli::resources::Resources;
use kition_cli::store::Store;
use kition_kit_host::protocol::template::{TemplateComments, TemplateProperties};
use kition_kit_host::{HeadlessKit, KitHome, KitResources, LaunchOptions, TemplateOptions};

use super::{Args, help};

/// How long the kit has to start, and to make the document.
const KIT_TIMEOUT: Duration = Duration::from_secs(60);

/// `kition template <args>`.
pub fn run(args: &[String]) -> ExitCode {
    let Some((command, rest)) = args.split_first() else { return help::print(&["template"]) };
    match command.as_str() {
        "--help" | "-h" | "help" => help::print(&["template"]),
        "new" => new(rest),
        other => help::unknown(&["template"], other),
    }
}

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("kition template new: {message}");
    ExitCode::FAILURE
}

/// `kition template new <kit> <template> <new file> [options]`.
fn new(args: &[String]) -> ExitCode {
    let path = ["template", "new"];
    if super::asks_help(args) {
        return help::print(&path);
    }
    let args = match Args::parse(args, &[], &["--author", "--title", "--comments", "--assets"]) {
        Ok(args) => args,
        Err(message) => return help::mistake(&path, message),
    };
    let [kit, template, target] = args.words.as_slice() else {
        return help::mistake(&path, "give the kit, the template and the new file");
    };
    let comments = match args.value("--comments") {
        None => None,
        Some("drop") => Some(TemplateComments::Drop),
        Some("keep") => Some(TemplateComments::Keep),
        Some(other) => return help::mistake(&path, format!("--comments takes keep or drop, not {other}")),
    };
    let properties = TemplateProperties { author: args.value("--author").map(str::to_owned), title: args.value("--title").map(str::to_owned) };
    let request = Request {
        template: PathBuf::from(template),
        target: PathBuf::from(target),
        assets: args.value("--assets").map(PathBuf::from),
        properties: (!properties.is_empty()).then_some(properties),
        comments,
    };
    let home = match Home::from_env() {
        Ok(home) => home,
        Err(message) => return fail(message),
    };
    let store = Store::new(home.clone());
    let name = kit.strip_prefix("kit.").unwrap_or(kit);
    let Some(installed) = store.kit(name).and_then(|kit| kit.in_use().cloned()) else {
        return fail(format!("the kit {name} is not installed: kition kit install {name}"));
    };
    match make(&installed.executable, &home, &request) {
        Ok(answer) => {
            println!("{answer}");
            ExitCode::SUCCESS
        }
        Err(message) => fail(message),
    }
}

/// What to make.
struct Request {
    template: PathBuf,
    target: PathBuf,
    assets: Option<PathBuf>,
    properties: Option<TemplateProperties>,
    comments: Option<TemplateComments>,
}

/// `path` made absolute against the current folder, `.` and `..` resolved by name.
fn absolute(path: &Path) -> Result<PathBuf, String> {
    let joined = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir().map_err(|e| e.to_string())?.join(path) };
    let mut clean = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::ParentDir => {
                clean.pop();
            }
            Component::CurDir => {}
            other => clean.push(other),
        }
    }
    Ok(clean)
}

/// An existing file, by its real path.
fn existing(path: &Path, what: &str) -> Result<PathBuf, String> {
    let real = std::fs::canonicalize(absolute(path)?).map_err(|_| format!("{what} {} does not exist", path.display()))?;
    if !real.is_file() {
        return Err(format!("{what} {} is not a file", path.display()));
    }
    Ok(real)
}

/// The deepest folder holding every path of `paths`.
fn common_folder(paths: &[&Path]) -> Option<PathBuf> {
    let mut common: Option<PathBuf> = None;
    for path in paths {
        let folder = path.parent()?;
        common = Some(match common {
            None => folder.to_path_buf(),
            Some(known) => known.ancestors().find(|ancestor| folder.starts_with(ancestor))?.to_path_buf(),
        });
    }
    common
}

/// `path` inside `workspace`, `/`-separated.
fn relative(workspace: &Path, path: &Path) -> Result<String, String> {
    let inside = path.strip_prefix(workspace).map_err(|_| format!("{} is outside {}", path.display(), workspace.display()))?;
    let parts: Vec<String> = inside.components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect();
    Ok(parts.join("/"))
}

/// The Kition workspace the new file in `folder` is made in: the nearest folder at or above it that
/// holds a `.kition/` folder, other than the one that is the command line's home `home`.
fn workspace_of(folder: &Path, home: &Path) -> Option<PathBuf> {
    let home = std::fs::canonicalize(home).ok();
    folder
        .ancestors()
        .find(|ancestor| {
            let data = ancestor.join(".kition");
            data.symlink_metadata().is_ok_and(|metadata| metadata.is_dir()) && std::fs::canonicalize(&data).ok() != home
        })
        .map(Path::to_path_buf)
}

/// Runs the kit and makes the document; answers the result as JSON.
fn make(executable: &Path, home: &Home, request: &Request) -> Result<String, String> {
    let template = existing(&request.template, "the template")?;
    let assets = request.assets.as_deref().map(|assets| existing(assets, "the attachments package")).transpose()?;
    let target = absolute(&request.target)?;
    let folder = target.parent().ok_or_else(|| format!("{} names no file", request.target.display()))?;
    let folder = std::fs::canonicalize(folder).map_err(|_| format!("the folder of {} does not exist", request.target.display()))?;
    let file_name = target.file_name().ok_or_else(|| format!("{} names no file", request.target.display()))?;
    let target = folder.join(file_name);
    let store = workspace_of(&folder, home.root());
    if target.symlink_metadata().is_ok() {
        return Err(format!("{} exists: a new document never replaces a file", request.target.display()));
    }
    let mut paths = vec![template.as_path(), target.as_path()];
    paths.extend(assets.as_deref());
    let workspace = common_folder(&paths).ok_or("the template and the new file have no folder in common")?;
    // The kit's private folder lies outside the folder it is served (KHP A58).
    let private = [KitHome::default_base(), home.root().join("run")]
        .into_iter()
        .find(|base| !absolute(base).is_ok_and(|base| base.starts_with(&workspace)))
        .ok_or_else(|| {
            format!(
                "{} holds every folder the kit could keep its own files in: put the template and the new file in a folder below it",
                workspace.display()
            )
        })?;

    let mut options = LaunchOptions::new(executable);
    options.workspace = Some(workspace.clone());
    options.private_base = Some(private);
    options.ready_timeout = KIT_TIMEOUT;
    options.initialize_timeout = KIT_TIMEOUT;
    let resources = Resources::new(home, kition_resources::registry::configured());
    options.resources = KitResources::of(executable, resources.fetches())?;
    let target_path = target.clone();
    let (template, target) = (relative(&workspace, &template)?, relative(&workspace, &target)?);
    let assets = assets.map(|assets| relative(&workspace, &assets)).transpose()?;
    let runtime = kition_kits::runtime().map_err(|error| format!("cannot start the kit: {error}"))?;
    runtime.block_on(async {
        let kit = HeadlessKit::launch(options).await.map_err(|error| format!("the kit did not start: {error}"))?;
        if !kit.serves(kition_kit_host::protocol::template::TEMPLATE_FEATURE) {
            let id = kit.kit_id().to_owned();
            kit.shutdown(Duration::from_secs(2)).await;
            return Err(format!("{id} makes no documents from templates (it does not list the feature template.instantiate)"));
        }
        let options = TemplateOptions { properties: request.properties.clone(), comments: request.comments, assets: assets.as_deref() };
        let made = kit.instantiate(&template, &target, options, KIT_TIMEOUT).await;
        kit.shutdown(Duration::from_secs(5)).await;
        let made = made.map_err(|error| match error.reason() {
            Some(reason) => format!("{error} ({reason})"),
            None => error.to_string(),
        })?;
        let made = match &store {
            Some(store) => kition_kits::template_store::settle(store, &target_path, None, made)?,
            None => made,
        };
        serde_json::to_string_pretty(&made).map_err(|error| error.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_workspace_is_the_deepest_folder_holding_every_file() {
        let paths = [Path::new("/w/a/b/t.dotx"), Path::new("/w/a/c/new.docx"), Path::new("/w/a/b/pictures.zip")];
        assert_eq!(common_folder(&paths), Some(PathBuf::from("/w/a")));
        assert_eq!(common_folder(&[Path::new("/w/a/t.md"), Path::new("/w/a/n.md")]), Some(PathBuf::from("/w/a")));
        assert_eq!(relative(Path::new("/w/a"), Path::new("/w/a/b/t.dotx")).unwrap(), "b/t.dotx");
        assert_eq!(absolute(Path::new("/w/a/../b/./c")).unwrap(), PathBuf::from("/w/b/c"));
    }

    #[test]
    fn the_new_file_is_settled_in_the_nearest_kition_workspace_but_never_the_home() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::create_dir_all(root.join("work/.kition")).unwrap();
        std::fs::create_dir_all(root.join("work/contracts/2026")).unwrap();
        std::fs::create_dir_all(root.join("loose")).unwrap();
        let home = root.join("work/.kition");
        assert_eq!(workspace_of(&root.join("work/contracts/2026"), &root.join("home")), Some(root.join("work")));
        assert_eq!(workspace_of(&root.join("loose"), &root.join("home")), None);
        // A `.kition/` that is the command line's home is no workspace.
        assert_eq!(workspace_of(&root.join("work/contracts"), &home), None);
    }
}
