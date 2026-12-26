//! The Kition home: `~/.kition` on every system, or the folder `KITION_HOME` names.
//!
//! ```text
//! ~/.kition/
//!   bin/                      kition itself, when an installer put it there
//!   apps/<app>.seen           when an app last used `kition mcp --app <app>` (`app_use.rs`)
//!   desktop/bin/              the kition that Kition Desktop brought: <version>/kition, `current` naming the
//!                             version to run, and kition, which starts that one
//!   kits/<kit>/<version>/     an installed kit version: kit.json and kition-<kit> (.exe on Windows)
//!   kits/<kit>/pinned         optional: the version to use instead of the newest
//!   kits/host.json            optional: the kits' versions Kition Desktop wants (`host_pins.rs`)
//!   resources/                the files the kits bring that not every document needs, once for all of them
//!   cache/                    the last kit index read from each address
//!   locks/<kit>.lock          held by the program that changes which version of a kit is in use
//!   tmp/                      downloads and unpacking in progress; never read as kits
//! ```

use std::path::{Path, PathBuf};

/// The variable that names the Kition home instead of `~/.kition`.
pub const HOME_VARIABLE: &str = "KITION_HOME";

/// The Kition home's folders.
#[derive(Clone, Debug)]
pub struct Home {
    root: PathBuf,
}

impl Home {
    /// The home at `root`.
    pub fn at(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// The home `KITION_HOME` names, else `.kition` in the person's home folder.
    pub fn from_env() -> Result<Self, String> {
        if let Some(root) = std::env::var_os(HOME_VARIABLE).filter(|value| !value.is_empty()) {
            return Ok(Self::at(root));
        }
        match std::env::home_dir() {
            Some(home) => Ok(Self::at(home.join(".kition"))),
            None => Err(format!("cannot tell where your home folder is: set {HOME_VARIABLE} to the folder kition keeps its kits in")),
        }
    }

    /// The home that Kition Desktop put this `kition` in: `executable` is in `desktop/bin/<version>/`
    /// there, and `desktop/bin/current` is there. A link to such a program is the program.
    pub fn of_desktop_command(executable: &Path) -> Option<Self> {
        let above = |executable: &Path| {
            let folder = executable.parent()?;
            semver::Version::parse(folder.file_name()?.to_str()?).ok()?;
            let bin = folder.parent()?;
            let home = Self::at(bin.parent()?.parent()?);
            (home.desktop_bin() == bin && bin.join("current").is_file()).then_some(home)
        };
        above(executable).or_else(|| above(&written(std::fs::canonicalize(executable).ok()?)))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `bin/`: where an installer puts `kition`.
    pub fn bin(&self) -> PathBuf {
        self.root.join("bin")
    }

    /// `desktop/bin/`: where Kition Desktop puts the `kition` it brings.
    pub fn desktop_bin(&self) -> PathBuf {
        self.root.join("desktop").join("bin")
    }

    /// `apps/`: when each app that was registered with a name last used `kition mcp`.
    pub fn apps(&self) -> PathBuf {
        self.root.join("apps")
    }

    /// `kits/`: one folder per kit, one folder per installed version in it.
    pub fn kits(&self) -> PathBuf {
        self.root.join("kits")
    }

    /// `resources/`: the kits' fonts and other such files, by their kind and content (`kition-resources`).
    pub fn resources(&self) -> PathBuf {
        self.root.join("resources")
    }

    /// `cache/`: the kit index as last read from each address.
    pub fn cache(&self) -> PathBuf {
        self.root.join("cache")
    }

    /// `locks/`: one file a kit, locked while a program changes its version in use (`Store::hold`).
    pub fn locks(&self) -> PathBuf {
        self.root.join("locks")
    }

    /// `data/`: what a gateway keeps for a person beside a workspace, never in it (view state),
    /// one folder per workspace.
    pub fn data(&self) -> PathBuf {
        self.root.join("data")
    }

    /// `tmp/`: work in progress. It is on the same volume as `kits/`, so a finished kit moves
    /// into place with one rename.
    pub fn tmp(&self) -> PathBuf {
        self.root.join("tmp")
    }
}

/// A canonical path as a person writes it, and as every program takes it: on Windows without the
/// `\\?\` before the drive.
fn written(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")).filter(|rest| rest.as_bytes().get(1) == Some(&b':')) {
        Some(rest) => PathBuf::from(rest),
        None => path,
    }
}

/// This machine's platform as the kit index names it: `darwin-arm64`, `darwin-x64`,
/// `linux-arm64`, `linux-x64`, `win32-x64`.
pub fn platform() -> String {
    kition_kits::definitions::bundle_platform()
}

/// A kit's executable file name on this system: `kition-note`, `kition-note.exe`.
pub fn executable_name(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}
