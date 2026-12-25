//! The files a kit brings (engine contract E9c), natively: those its `resources.lock.json` lists,
//! read from the folders of this machine that keep them by their content (`kition-resources`), and
//! asked of the host when none has one (`resources.fetch`). The process downloads nothing itself.

use std::fmt;
use std::path::Path;
use std::time::{Duration, Instant};

use kition_kit::KitDocument;
use kition_kit::resources::Reader;
use kition_kit_server::protocol::methods::ResourcesFetch;
use kition_kit_server::protocol::{HOST_SERVICE_RESOURCES, ResourceStatus, ResourcesFetchParams};
use kition_kit_server::{ErrorReason, Host, RpcError};
use kition_resources::{Folder, Lock};

use crate::{FONT_ROUNDS, package_resources_in};

/// How long to wait before the host is asked again about a file on its way.
const AGAIN: Duration = Duration::from_millis(100);

/// The files the kit brings, and where they are on this machine.
#[derive(Default)]
pub(crate) struct PackageFiles {
    lock: Option<Lock>,
    folders: Vec<Folder>,
    /// The `resources/` folder of a package without a lock, whose files are there by their paths.
    plain: Option<Reader>,
}

/// Files that could not be had, each with why.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Missing(Vec<(String, String)>);

impl fmt::Display for Missing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let files: Vec<String> = self.0.iter().map(|(path, why)| format!("{path} ({why})")).collect();
        f.write_str(&files.join(", "))
    }
}

impl Missing {
    /// The refusal of what needed them; `state` says what became of the document.
    pub(crate) fn error(&self, state: &str) -> RpcError {
        let detail = format!("this needs files of the kit that are not on this machine: {self}. Try again once they can be downloaded; {state}");
        RpcError::kit_detail(ErrorReason::IoError, detail)
    }
}

impl PackageFiles {
    /// Those of the package this executable is in: the lock beside it, its own `resources/` folder,
    /// the machine's (which a host names, and which is in the kition home without one).
    pub(crate) fn beside_the_executable() -> Self {
        let Some(package) = std::env::current_exe().ok().and_then(|program| program.parent().map(Path::to_path_buf)) else { return Self::default() };
        let named = std::env::var_os(kition_kit_host::RESOURCES_VARIABLE).filter(|folder| !folder.is_empty()).map(std::path::PathBuf::from);
        let home = || {
            let root = std::env::var_os("KITION_HOME").filter(|root| !root.is_empty()).map(std::path::PathBuf::from);
            root.or_else(|| std::env::home_dir().map(|home| home.join(".kition"))).map(|root| root.join("resources"))
        };
        Self::of(&package, named.or_else(home))
    }

    pub(crate) fn of(package: &Path, shared: Option<std::path::PathBuf>) -> Self {
        let lock = Lock::beside(package).inspect_err(|why| eprintln!("{why}: the kit's fonts and other files cannot be read")).ok().flatten();
        let own = package.join("resources");
        let plain = if lock.is_none() { package_resources_in(own.clone()) } else { None };
        Self { lock, folders: [Some(own), shared].into_iter().flatten().map(Folder::new).collect(), plain }
    }

    /// Whether the package has any.
    pub(crate) fn any(&self) -> bool {
        self.lock.is_some() || self.plain.is_some()
    }

    /// The bytes of the file at `path`, when they are on this machine and are the right ones.
    pub(crate) fn read(&self, path: &str) -> Option<Vec<u8>> {
        match &self.lock {
            Some(lock) => lock.file(path).and_then(|file| self.folders.iter().find_map(|folder| folder.read(file))),
            None => self.plain.as_ref().and_then(|read| read(path)),
        }
    }

    /// Gives the engine what `document` asks for until it asks for nothing more. Answers whether
    /// anything came.
    pub(crate) fn settle<D: KitDocument>(&self, host: Option<&Host>, document: &mut D, limit: Duration) -> Result<bool, Missing> {
        let mut came = false;
        if self.any() {
            for _ in 0..FONT_ROUNDS {
                let paths = document.package_resources();
                if paths.is_empty() {
                    break;
                }
                let gave = self.give::<D>(host, &paths, limit);
                if !matches!(gave, Ok(false)) {
                    document.resources_came();
                }
                came |= gave?;
            }
        }
        Ok(came)
    }

    /// Gives the engine the files at `paths`, waiting `limit` at most for those on their way. The
    /// engine gets those there are, also when some are missing; it is never told that one does not
    /// exist, so it asks again. Answers whether it took any.
    pub(crate) fn give<D: KitDocument>(&self, host: Option<&Host>, paths: &[String], limit: Duration) -> Result<bool, Missing> {
        if !self.any() || paths.is_empty() {
            return Ok(false);
        }
        let mut took = false;
        let mut left: Vec<String> = Vec::new();
        for path in paths {
            match self.read(path) {
                Some(bytes) => took |= D::add_package_resource(path, bytes),
                None => left.push(path.clone()),
            }
        }
        let until = Instant::now() + limit;
        let mut missing = Vec::new();
        while !left.is_empty() {
            let Some(host) = host.filter(|host| host.serves(HOST_SERVICE_RESOURCES)) else {
                missing.extend(left.drain(..).map(|path| (path, "no host gets it".to_owned())));
                break;
            };
            let files = match host.request::<ResourcesFetch>(&ResourcesFetchParams { paths: left.clone() }) {
                Ok(answer) => answer.files,
                Err(error) => {
                    missing.extend(left.drain(..).map(|path| (path, error.message.clone())));
                    break;
                }
            };
            left.clear();
            let late = Instant::now() >= until;
            for file in files {
                match file.status {
                    ResourceStatus::Here => match self.read(&file.path) {
                        Some(bytes) => took |= D::add_package_resource(&file.path, bytes),
                        None => missing.push((file.path, "the file on this machine is not the right one".to_owned())),
                    },
                    ResourceStatus::Coming if late => missing.push((file.path, "still being downloaded".to_owned())),
                    ResourceStatus::Coming => left.push(file.path),
                    ResourceStatus::Unavailable => missing.push((file.path, file.detail.unwrap_or_default())),
                    ResourceStatus::Unlisted => missing.push((file.path, "the kit does not list it".to_owned())),
                }
            }
            if !left.is_empty() {
                std::thread::sleep(AGAIN);
            }
        }
        if missing.is_empty() { Ok(took) } else { Err(Missing(missing)) }
    }
}
