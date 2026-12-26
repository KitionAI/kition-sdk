//! What a desktop app that shares this Kition home wants of the kits: `kits/host.json`, which Kition
//! Desktop writes when it starts. It ships every kit's editor, and names here the version of each
//! kit's program that goes with it, with what is needed to download that program without a kit index. A
//! kit that is not installed is installed at that version (`supply.rs`), so the app and `kition` have
//! one version of it and download it once. The kit index has the packages; `program` here is for when
//! the index cannot be read or has not that version. `kition mcp --index` goes by its index alone.
//!
//! ```json
//! {
//!   "format": 1, "host": "Kition Desktop", "version": "0.2.2026122611", "executable": "/Applications/Kition.app/Contents/MacOS/kition",
//!   "kits": {
//!     "sheet": {
//!       "name": "Sheet", "version": "0.2.2026122601", "protocol": "kition-kit/1", "extensions": ["xlsx"], "views": ["ods"],
//!       "program": { "package": "@kition/sheet-darwin-arm64", "size": 9123456, "integrity": "sha512-..." }
//!     }
//!   }
//! }
//! ```
//!
//! Every field shown is required, and the app may add others. `name` is what a person calls the kit,
//! `program` the npm package for this machine, and a kit without one for it is left out. The file
//! counts while the app is there: one that cannot be read, is of another format, names a package that
//! is not the kit's, or whose `executable` is not a program's file any more is as no file.

use std::collections::BTreeMap;
use std::path::PathBuf;

use kition_resources::registry::{self, Scope};
use serde::Deserialize;

use crate::home::Home;
use crate::index::{Archive, Index, IndexKit, IndexVersion, Loaded, SCHEMA_VERSION};

/// The format this program reads.
pub const FORMAT: u64 = 1;

/// The name of the file, in the home's `kits/`.
pub const FILE_NAME: &str = "host.json";

/// What the desktop app of a Kition home wants.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostPins {
    /// What a person calls the app: `Kition Desktop`.
    pub host: String,
    /// The app's version.
    pub version: String,
    /// The app's program.
    pub executable: PathBuf,
    /// Its kits as a kit index lists them: each at the one version the app wants, with the package for
    /// this machine.
    pub index: Index,
}

#[derive(Deserialize)]
struct File {
    format: u64,
    host: String,
    version: String,
    executable: PathBuf,
    kits: BTreeMap<String, Kit>,
}

#[derive(Deserialize)]
struct Kit {
    name: String,
    version: String,
    protocol: String,
    extensions: Vec<String>,
    views: Vec<String>,
    program: Archive,
}

impl HostPins {
    /// The pins in `home`, when there are any that count.
    pub fn read(home: &Home) -> Option<Self> {
        let text = std::fs::read_to_string(home.kits().join(FILE_NAME)).ok()?;
        let file: File = serde_json::from_str(&text).ok()?;
        if file.format != FORMAT || !file.executable.is_file() {
            return None;
        }
        let platform = crate::home::platform();
        let kits = file.kits.into_iter().map(|(short, kit)| {
            let id = format!("kit.{short}");
            let program = BTreeMap::from([(platform.clone(), kit.program)]);
            let versions = BTreeMap::from([(kit.version, IndexVersion { protocol: kit.protocol, platforms: program, ui: None })]);
            (short, IndexKit { id, name: kit.name, extensions: kit.extensions, views: kit.views, versions })
        });
        let index = Index { schema_version: SCHEMA_VERSION, kits: kits.collect() };
        index.check(&Scope::from_env().ok()?).ok()?;
        Some(Self { host: file.host, version: file.version, executable: file.executable, index })
    }

    /// The pins as an index that was read, which the store installs from.
    pub fn loaded(&self) -> Loaded {
        Loaded { index: self.index.clone(), location: format!("{} {}", self.host, self.version), stale: None, registries: registry::configured() }
    }
}
