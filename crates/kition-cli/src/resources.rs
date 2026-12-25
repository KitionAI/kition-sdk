//! The kits' resources in the kition home (docs/standards/kit-resources.md): `resources/` holds them
//! once for every kit, each named by its content, and a kit's `resources.lock.json` says which it may
//! ask for. One that is not there comes from the npm package its lock names, from the registries the
//! kits come from (`registry.rs`).

use std::path::{Path, PathBuf};

use kition_resources::{Fetches, Folder, Lock, LockedFile, Source, State};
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

    #[must_use]
    pub fn fetches(&self) -> &Fetches {
        &self.0
    }

    /// Installs what `lock` says comes with its kit; every reason when some of it does not.
    pub fn install(&self, lock: &Lock, limit: std::time::Duration) -> Result<usize, String> {
        let with_kit: Vec<&LockedFile> = lock.files.iter().filter(|file| file.install == kition_resources::Install::Kit).collect();
        for file in &with_kit {
            // All of them at once; the waiting comes after.
            self.0.ask(lock, file);
        }
        let failed: Vec<String> = with_kit
            .iter()
            .filter_map(|file| match self.0.wait(lock, file, limit) {
                State::Here => None,
                State::Coming => Some(format!("{} is still on its way", file.path)),
                State::Unavailable(why) => Some(why),
                State::Unlisted => Some(format!("{} is not listed", file.path)),
            })
            .collect();
        if failed.is_empty() { Ok(with_kit.len()) } else { Err(failed.join("; ")) }
    }
}

/// The folders under the home's `kits/` that may hold a lock: each kit's versions and editors.
#[must_use]
pub fn kit_folders(home: &Home) -> Vec<PathBuf> {
    let below = |folder: PathBuf| {
        std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| path.is_dir()).collect::<Vec<_>>()
    };
    let mut folders = Vec::new();
    for kit in below(home.kits()) {
        folders.extend(below(kit.join(crate::editors::UI_FOLDER)));
        folders.extend(below(kit).into_iter().filter(|folder| folder.file_name().is_some_and(|name| name != crate::editors::UI_FOLDER)));
    }
    folders
}

/// How long a page's request waits for a file on its way.
const PAGE_WAIT: std::time::Duration = std::time::Duration::from_secs(300);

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
        for folder in self.local.iter().cloned().chain(kit_folders(&self.home)) {
            let Ok(Some(lock)) = Lock::beside(&folder) else { continue };
            let Some(file) = lock.named(name) else { continue };
            // A build that has its own files beside its engine needs no download.
            let own = Folder::new(folder.join("resources"));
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
