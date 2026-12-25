//! The kits' resources in the kition home (docs/standards/kit-resources.md): `resources/` holds them
//! once for every kit, each named by its content, and a kit's `resources.lock.json` says which it may
//! ask for. One that is not there comes from the npm package its lock names, from the registries the
//! kits come from (`registry.rs`).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kition_resources::{Fetches, Folder, Install, Lock, LockedFile, Source, State};
use semver::Version;

use crate::home::Home;
use crate::registry::{Registries, download_unchecked};

/// The npm registries as a source of resource packages.
struct Npm(Registries);

/// What a package may have besides the files the lock lists: its licences and its package.json.
const EXTRAS: u64 = 1 << 20;

impl Source for Npm {
    fn get(&self, from: &str, files: &[LockedFile], into: &Path, checked: &dyn Fn(&LockedFile, &Path) -> bool) -> Result<(), String> {
        let (package, version) = package_of(from)?;
        let limit = files.iter().map(|file| file.size).sum::<u64>() + EXTRAS;
        let archive = into.join("package.tgz");
        let mut tried = Vec::new();
        for registry in &self.0.0 {
            let got =
                download_unchecked(registry, package, &version, limit, &archive).and_then(|()| take(&archive, files, into)).and_then(
                    |()| match files.iter().find(|file| !checked(file, &into.join(file.name()))) {
                        Some(file) => Err(format!("{} in it is not the file the kit's lock names: refused", file.path)),
                        None => Ok(()),
                    },
                );
            match got {
                Ok(()) => return Ok(()),
                Err(why) => tried.push(format!("{registry}: {why}")),
            }
        }
        Err(format!("{from} could not be downloaded (tried {})", tried.join("; ")))
    }
}

/// `<name>@<version>`, when both are plain.
fn package_of(from: &str) -> Result<(&str, String), String> {
    let refused = || format!("{from} is no npm package and version");
    let (package, version) = from.rsplit_once('@').ok_or_else(refused)?;
    let name =
        package.strip_prefix('@').and_then(|scoped| scoped.split_once('/')).map_or(package, |(scope, name)| if scope.is_empty() { "" } else { name });
    let plain =
        |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_' | b'.'));
    let version = Version::parse(version).map_err(|_| refused())?;
    if !plain(name) || name.starts_with('.') {
        return Err(refused());
    }
    Ok((package, version.to_string()))
}

/// Takes `files` out of the package `archive` (`package/<path>`) into the folder `into`, by the names
/// the lock gives them. Nothing else of the archive is written, whatever its names are.
fn take(archive: &Path, files: &[LockedFile], into: &Path) -> Result<(), String> {
    use std::io::Read as _;
    let broken = |error: std::io::Error| format!("not a .tar.gz archive: {error}");
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(std::fs::File::open(archive).map_err(|error| error.to_string())?));
    let mut left: Vec<&LockedFile> = files.iter().collect();
    for entry in tar.entries().map_err(broken)? {
        let entry = entry.map_err(broken)?;
        let path = entry.path().map_err(broken)?.into_owned();
        let Some(at) = left.iter().position(|file| path == Path::new("package").join(&file.path)) else { continue };
        let file = left.swap_remove(at);
        let mut out = std::fs::File::create(into.join(file.name())).map_err(|error| error.to_string())?;
        std::io::copy(&mut entry.take(file.size + 1), &mut out).map_err(|error| format!("unpacking {} failed: {error}", file.path))?;
    }
    left.first().map_or(Ok(()), |file| Err(format!("it holds no {}", file.path)))
}

/// The resources of one kition home, got from npm.
#[derive(Clone)]
pub struct Resources(Fetches);

impl Resources {
    pub fn new(home: &Home, registries: Registries) -> Self {
        Self(Fetches::new(Folder::new(home.resources()), home.tmp(), Npm(registries)))
    }

    /// The same over `fetches`, which something else of this program gets its files with too.
    #[must_use]
    pub fn over(fetches: Fetches) -> Self {
        Self(fetches)
    }

    #[must_use]
    pub fn fetches(&self) -> &Fetches {
        &self.0
    }

    /// What `lock` lists and the home has not: only what comes with the kit, or all of it.
    #[must_use]
    pub fn missing(&self, lock: &Lock, all: bool) -> Vec<LockedFile> {
        lock.files.iter().filter(|file| (all || file.install == Install::Kit) && !self.0.folder().has(file)).cloned().collect()
    }

    /// Starts getting what comes with the kit installed in `folder`, and waits for none of it: a kit
    /// that needs one before it is here waits for it, or says so.
    pub fn begin(&self, folder: &Path) {
        match Lock::beside(folder) {
            Ok(Some(lock)) => {
                for file in self.missing(&lock, false) {
                    self.0.ask(&lock, &file);
                }
            }
            Ok(None) => {}
            Err(why) => eprintln!("kition: {}: {why}", folder.display()),
        }
    }

    /// Gets `files` of `lock`, waiting `limit` at most for each; why, when some of them did not come.
    pub fn bring(&self, lock: &Lock, files: &[LockedFile], limit: Duration) -> Result<(), String> {
        for file in files {
            // All of them at once; the waiting comes after.
            self.0.ask(lock, file);
        }
        // The files of one package fail for one reason.
        let mut failed = BTreeSet::new();
        for file in files {
            match self.0.wait(lock, file, limit) {
                State::Here => {}
                State::Coming => drop(failed.insert(format!("{} is still on its way", file.path))),
                State::Unavailable(why) => drop(failed.insert(why)),
                State::Unlisted => drop(failed.insert(format!("{} is not listed", file.path))),
            }
        }
        if failed.is_empty() { Ok(()) } else { Err(failed.into_iter().collect::<Vec<_>>().join("; ")) }
    }
}

/// The lock of one kit version, or of its editor, installed in a home.
pub struct KitLock {
    /// The kit's short name: `note`.
    pub kit: String,
    /// The folder it is in, beside the `kit.json`.
    pub folder: PathBuf,
    /// What it says, or why it cannot be read.
    pub lock: Result<Lock, String>,
}

/// Every lock under the home's `kits/`: each kit's versions and editors.
#[must_use]
pub fn kit_locks(home: &Home) -> Vec<KitLock> {
    let below = |folder: PathBuf| {
        let mut found: Vec<PathBuf> = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        found.retain(|path| path.is_dir());
        found.sort();
        found
    };
    let mut locks = Vec::new();
    for kit in below(home.kits()) {
        let name = kit.file_name().unwrap_or_default().to_string_lossy().into_owned();
        for folder in below(kit.clone()).into_iter().chain(below(kit.join(crate::editors::UI_FOLDER))) {
            if let Some(lock) = Lock::beside(&folder).transpose() {
                locks.push(KitLock { kit: name.clone(), folder, lock });
            }
        }
    }
    locks
}

/// The folder in a kit's package that holds the files themselves, when it was made to need no
/// download: `kition kit pack`, a development build.
pub const OWN_FOLDER: &str = "resources";

/// How long a page's request waits for a file on its way.
const PAGE_WAIT: Duration = Duration::from_secs(300);

/// The resources `kition gateway` serves its pages: the home's, for the kits installed there and for
/// the development builds in `local`.
pub struct GatewayResources {
    home: Home,
    local: Vec<PathBuf>,
    resources: Resources,
}

impl GatewayResources {
    pub fn new(home: Home, local: Vec<PathBuf>, resources: Resources) -> Self {
        Self { home, local, resources }
    }
}

impl kition_kits_http::resources::ResourceStore for GatewayResources {
    fn get(&self, name: &str) -> kition_kits_http::resources::Resource {
        use kition_kits_http::resources::Resource;
        let fetches = self.resources.fetches();
        let path = fetches.folder().root().join(name);
        if path.is_file() {
            return Resource::Here(path);
        }
        let local = self.local.iter().filter_map(|folder| Some((folder.clone(), Lock::beside(folder).ok()??)));
        let installed = kit_locks(&self.home).into_iter().filter_map(|kit| Some((kit.folder, kit.lock.ok()?)));
        for (folder, lock) in local.chain(installed) {
            let Some(file) = lock.named(name) else { continue };
            // A build that has its own files beside its engine needs no download.
            let own = Folder::new(folder.join(OWN_FOLDER));
            if own.has(file) {
                return Resource::Here(own.path(file));
            }
            return match fetches.wait(&lock, file, PAGE_WAIT) {
                State::Here => Resource::Here(fetches.folder().path(file)),
                State::Coming => Resource::Unavailable(format!("{} is still being downloaded", file.path)),
                State::Unavailable(why) => Resource::Unavailable(why),
                State::Unlisted => Resource::Unlisted,
            };
        }
        Resource::Unlisted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kition_kits_http::resources::{Resource, ResourceStore as _};
    use kition_resources::sha256_of;

    /// A registry that has the file only while `online` is there.
    struct Fake(PathBuf);

    impl Source for Fake {
        fn get(&self, _from: &str, files: &[LockedFile], into: &Path, _checked: &dyn Fn(&LockedFile, &Path) -> bool) -> Result<(), String> {
            if !self.0.exists() {
                return Err("no connection".to_owned());
            }
            std::fs::write(into.join(files[0].name()), b"a face").map_err(|error| error.to_string())
        }
    }

    #[test]
    fn a_page_gets_what_an_installed_kit_lists_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::at(dir.path().join("home"));
        let online = dir.path().join("online");
        let resources = Resources::over(Fetches::new(Folder::new(home.resources()), home.tmp(), Fake(online.clone())));
        let gateway = GatewayResources::new(home.clone(), Vec::new(), resources);
        let name = format!("{}.ttf", sha256_of(b"a face"));
        assert!(matches!(gateway.get(&name), Resource::Unlisted), "no kit is installed");

        let editor = home.kits().join("note").join(crate::editors::UI_FOLDER).join("0.1.0");
        std::fs::create_dir_all(&editor).unwrap();
        let lock = format!(
            r#"{{"format":1,"files":[{{"path":"fonts/a/A.ttf","sha256":"{}","size":6,"install":"use","from":"@kition/a@1.0.0"}}]}}"#,
            sha256_of(b"a face")
        );
        std::fs::write(editor.join(kition_resources::FILE_NAME), lock).unwrap();
        assert!(matches!(gateway.get(&name), Resource::Unavailable(why) if why.contains("no connection")));

        std::fs::write(&online, "").unwrap();
        // One that failed is tried again a little later.
        std::thread::sleep(Duration::from_millis(2100));
        let Resource::Here(path) = gateway.get(&name) else { panic!("it is here once it can be had") };
        assert_eq!(std::fs::read(path).unwrap(), b"a face");
        assert!(matches!(gateway.get(&format!("{}.ttf", "0".repeat(64))), Resource::Unlisted));
    }
}
