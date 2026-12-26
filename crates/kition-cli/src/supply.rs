//! The store's kits for `kition mcp`, and the supply that installs the others when the agent
//! first names a file of theirs (`kition_kits::supply`): at the version the desktop app of this home wants
//! (`host_pins.rs`), else the newest of the kit index.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use kition_kits::KitDefinition;
use kition_kits::definitions::Found;
use kition_kits::supply::{KitSupply, SupplyError};
use serde_json::json;

use crate::host_pins::HostPins;
use crate::index::{self, Freshness, Index, IndexKit, Loaded, Source};
use crate::resources::Resources;
use crate::store::Store;

/// How old a kept index `kition mcp` starts with before it reads the index again.
pub const STARTUP_FRESHNESS: Duration = Duration::from_secs(3600);

/// The kits in use in the store, each with its executable. A version whose `kit.json` declares
/// no usable kit is skipped, with a warning.
pub fn installed(store: &Store) -> Vec<Found> {
    store
        .list()
        .iter()
        .filter_map(|kit| {
            let installed = kit.in_use()?;
            match KitDefinition::from_manifest_in(&installed.manifest, &installed.folder) {
                Ok(definition) => Some((definition, Some(installed.executable.clone()))),
                Err(error) => {
                    eprintln!("kition: {} {} in {}: {error}", kit.name, installed.version, installed.folder.display());
                    None
                }
            }
        })
        .collect()
}

/// A definition worded from what the index says of a kit, for the tools that install it: never run.
fn placeholder(name: &str, kit: &IndexKit) -> Option<&'static KitDefinition> {
    let manifest = json!({
        "id": kit.id,
        "name": kit.name,
        "version": kit.latest().map(|version| version.to_string()).unwrap_or_default(),
        "formats": [{ "id": name, "extensions": kit.extensions, "role": "edit" }, { "id": format!("{name}-view"), "extensions": kit.views, "role": "view" }],
        "agent": { "prefix": name },
    });
    KitDefinition::from_manifest(&manifest).ok()
}

/// Whether some version of `kit` runs here: it speaks this program's protocol and is built for this
/// machine.
fn runs(name: &str, kit: &IndexKit) -> bool {
    Store::choose(name, kit, None, &crate::home::platform()).is_ok()
}

/// Installs kits into the store while `kition mcp` serves.
pub struct StoreSupply {
    store: Store,
    source: Source,
    resources: Resources,
    /// Whether it installs (`--no-install` turns it off: it then says how to install instead).
    installs: bool,
    loaded: Mutex<Option<Loaded>>,
    /// Why the index could not be read at startup, when it could not.
    unreachable: Option<String>,
    available: Vec<&'static KitDefinition>,
}

impl StoreSupply {
    /// The supply for `store`, with the index from `source` (the kept copy when it is recent).
    pub fn new(store: Store, source: Source, resources: Resources, installs: bool) -> Self {
        let (loaded, unreachable) = match index::load(store.home(), &source, Freshness::Within(STARTUP_FRESHNESS)) {
            Ok(loaded) => (Some(loaded), None),
            Err(error) => (None, Some(error)),
        };
        let mut kits = loaded.as_ref().map(|loaded| loaded.index.kits.clone()).unwrap_or_default();
        if let Some(pins) = HostPins::read(store.home()) {
            kits.extend(pins.index.kits.into_iter().filter(|(name, kit)| runs(name, kit)));
        }
        let available = kits.iter().filter_map(|(name, kit)| placeholder(name, kit)).collect();
        Self { store, source, resources, installs, loaded: Mutex::new(loaded), unreachable, available }
    }

    /// The desktop app's pins, when they have a kit for `extension` that this program can run: no index is
    /// read then. They are read now, since the app may have come or gone while this server runs.
    fn pinned(&self, extension: &str) -> Option<Loaded> {
        let pins = HostPins::read(self.store.home())?;
        pins.index.for_extension(extension).filter(|(name, kit)| runs(name, kit))?;
        Some(pins.loaded())
    }

    fn index(&self) -> Result<Loaded, String> {
        let mut loaded = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(loaded) = loaded.as_ref().filter(|loaded| loaded.stale.is_none()) {
            return Ok(loaded.clone());
        }
        let fresh = index::load(self.store.home(), &self.source, Freshness::Now)?;
        *loaded = Some(fresh.clone());
        Ok(fresh)
    }
}

fn kinds(index: &Index) -> String {
    let kinds: Vec<String> = index.kits.values().map(|kit| format!("{} (.{})", kit.name, kit.extensions.join(", ."))).collect();
    if kinds.is_empty() { "no kit".to_owned() } else { kinds.join("; ") }
}

/// The bundled skills can advertise a published format even when the active index omits its kit.
fn local_kit_hint(extension: &str) -> Option<String> {
    const OWNERS: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/skill_extensions.rs"));
    let (_, kit) = OWNERS.iter().find(|(ext, _)| *ext == extension)?;
    Some(format!(
        "The Kition {kit} kit for .{extension} files is not installed. Ask the person to run `kition kit add /path/to/kition-{kit}` with the folder containing its kit.json and built headless executable, then restart this server."
    ))
}

impl KitSupply for StoreSupply {
    fn available(&self) -> Vec<&'static KitDefinition> {
        self.available.clone()
    }

    fn unavailable(&self) -> Option<String> {
        self.unreachable.as_ref().map(|error| {
            format!(
                "the kit index cannot be read ({error}). Ask the person to connect, or to run `kition kit install <kit>`, then restart this server."
            )
        })
    }

    fn installs(&self) -> bool {
        self.installs
    }

    fn install(&self, extension: &str) -> Result<Found, SupplyError> {
        let pinned = self.pinned(extension);
        let held = pinned.is_some();
        let loaded = pinned.map_or_else(|| self.index(), Ok).map_err(|error| {
            if let Some(hint) = local_kit_hint(extension) {
                return SupplyError::new("unavailable", format!("{hint} The kit index could not be read: {error}"));
            }
            SupplyError::new(
                "unavailable",
                format!("The kit for .{extension} files is not installed, and the kit index cannot be read to install it: {error}. Try again later, or ask the person to run `kition kit install <kit>` when online."),
            )
        })?;
        let Some((name, kit)) = loaded.index.for_extension(extension) else {
            if let Some(hint) = local_kit_hint(extension) {
                return Err(SupplyError::new("failed", format!("{hint} The current index lists no kit for this extension.")));
            }
            return Err(SupplyError::new(
                "unknown-type",
                format!("No Kition kit opens .{extension} files. The kits there are: {}.", kinds(&loaded.index)),
            ));
        };
        if !self.installs {
            return Err(SupplyError::new(
                "off",
                format!(
                    "{} (for .{extension} files) is not installed, and this server installs no kits (`--no-install`). Ask the person to run `kition kit install {name}`, then restart this server.",
                    kit.name
                ),
            ));
        }
        let platform = crate::home::platform();
        if let Err(why) = Store::choose(name, kit, None, &platform) {
            let ours = crate::protocol();
            let reason = if kit.versions.values().any(|entry| entry.protocol == ours) { "failed" } else { "protocol" };
            return Err(SupplyError::new(reason, format!("{} (for .{extension} files) cannot be installed: {why}. Tell the person.", kit.name)));
        }
        // The app's kit may have come since this server started, at whichever version the app has in use.
        if !(held && self.store.kit(name).is_some()) {
            self.store.install(&loaded, name, None).map_err(|why| {
                SupplyError::new(
                    "unavailable",
                    format!("Installing {} (for .{extension} files) failed: {why}. Try again; if it keeps failing, tell the person.", kit.name),
                )
            })?;
        }
        let Some(stored) = self.store.kit(name) else {
            return Err(SupplyError::new("failed", format!("{} was installed and then not found in the store", kit.name)));
        };
        let installed = stored.in_use().ok_or_else(|| SupplyError::new("failed", format!("{} has no version in use", kit.name)))?;
        self.resources.begin(&installed.folder);
        let definition =
            KitDefinition::from_manifest_in(&installed.manifest, &installed.folder).map_err(|error| SupplyError::new("failed", error))?;
        Ok((definition, Some(installed.executable.clone())))
    }
}

/// The store for `kition mcp`: its kits, and the supply. `None` for the supply leaves on-demand
/// installs out entirely.
pub fn for_mcp(store: Store, source: Source, resources: Resources, installs: bool) -> (Vec<Found>, Option<Arc<dyn KitSupply>>) {
    let found = installed(&store);
    let supply: Arc<dyn KitSupply> = Arc::new(StoreSupply::new(store, source, resources, installs));
    (found, Some(supply))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kit_the_index_offers_opens_what_it_views_read_only() {
        let kit: index::IndexKit =
            serde_json::from_value(json!({ "id": "kit.sheet", "name": "Sheet", "extensions": ["xlsx"], "views": ["csv", "ods"], "versions": {} }))
                .unwrap_or_else(|error| panic!("{error}"));
        let definition = placeholder("sheet", &kit).unwrap_or_else(|| panic!("a definition"));
        assert_eq!((definition.extensions, definition.views), (&["xlsx"][..], &["csv", "ods"][..]));
        let older: index::IndexKit = serde_json::from_value(json!({ "id": "kit.note", "name": "Note", "extensions": ["md"], "versions": {} }))
            .unwrap_or_else(|error| panic!("{error}"));
        assert!(older.views.is_empty(), "an index without views reads as none");
        assert!(placeholder("note", &older).unwrap_or_else(|| panic!("a definition")).views.is_empty());
    }
}
