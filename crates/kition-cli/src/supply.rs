//! The store's kits for `kition mcp`, and the supply that installs the others when the agent
//! first names a file of theirs (`kition_kits::supply`): from the kit index, at the version the
//! desktop app of this home wants (`host_pins.rs`), else at its newest.

use std::sync::{Arc, Mutex, Once, PoisonError};
use std::time::Duration;

use kition_kits::KitDefinition;
use kition_kits::definitions::Found;
use kition_kits::supply::{KitSupply, SupplyError};
use semver::Version;
use serde_json::json;

use crate::host_pins::HostPins;
use crate::index::{self, Freshness, Index, IndexKit, Loaded, Source};
use crate::resources::Resources;
use crate::store::{Installed, Kept, Store, StoredKit};

/// How old a kept index `kition mcp` starts with before it reads the index again.
pub const STARTUP_FRESHNESS: Duration = Duration::from_secs(3600);

/// The version of `kit` in use, kept in the store until this process ends ([`Store::keep`]); `None` when
/// no version is there any more. Another program may be moving the kit to its next version: then it is
/// that one.
fn kept(store: &Store, kit: &StoredKit) -> Result<Option<Installed>, String> {
    let mut used = kit.in_use().cloned();
    for _ in 0..5 {
        let Some(installed) = used else { return Ok(None) };
        match store.keep(&installed)? {
            Kept::Held => return Ok(Some(installed)),
            Kept::NotPossible(why) => {
                static SAID: Once = Once::new();
                SAID.call_once(|| eprintln!("kition: nothing keeps the kits here while this program runs ({why}): remove none until it has ended"));
                return Ok(Some(installed));
            }
            Kept::Gone => used = store.kit(&kit.name).and_then(|kit| kit.in_use().cloned()),
        }
    }
    Err(format!("{} is being changed by another program: try again in a moment", kit.name))
}

/// The kits in use in the store, each with its executable, for as long as this process runs. A version
/// whose `kit.json` declares no usable kit is skipped, with a warning.
pub fn installed(store: &Store) -> Vec<Found> {
    store
        .list()
        .iter()
        .filter_map(|kit| {
            let installed = kept(store, kit).unwrap_or_else(|why| {
                eprintln!("kition: {why}");
                None
            })?;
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

/// The kit that opens a kind of file, and what it is installed from.
struct Offer {
    loaded: Loaded,
    /// Its short name in `loaded`; `None` when no kit opens the file.
    name: Option<String>,
    /// The version the desktop app wants; `None`, and the newest is installed, when it wants none.
    wanted: Option<Version>,
}

/// Installs kits into the store while `kition mcp` serves.
pub struct StoreSupply {
    store: Store,
    source: Source,
    resources: Resources,
    /// Whether it installs (`--no-install` turns it off: it then says how to install instead).
    installs: bool,
    /// Whether the desktop app's word on versions counts: not where a person named the index to
    /// install from (`--index`).
    follows_app: bool,
    loaded: Mutex<Option<Loaded>>,
    /// Why the index could not be read at startup, when it could not.
    unreachable: Option<String>,
    available: Vec<&'static KitDefinition>,
}

impl StoreSupply {
    /// The supply for `store`, with the index from `source` (the kept copy when it is recent).
    pub fn new(store: Store, source: Source, resources: Resources, installs: bool, follows_app: bool) -> Self {
        let (loaded, unreachable) = match index::load(store.home(), &source, Freshness::Within(STARTUP_FRESHNESS)) {
            Ok(loaded) => (Some(loaded), None),
            Err(error) => (None, Some(error)),
        };
        let mut kits = loaded.as_ref().map(|loaded| loaded.index.kits.clone()).unwrap_or_default();
        let mut supply = Self { store, source, resources, installs, follows_app, loaded: Mutex::new(loaded), unreachable, available: Vec::new() };
        for (name, kit) in supply.pins().map(|pins| pins.index.kits).unwrap_or_default() {
            kits.entry(name).or_insert(kit);
        }
        supply.available = kits.iter().filter_map(|(name, kit)| placeholder(name, kit)).collect();
        supply
    }

    /// What the desktop app wants of the kits this program can run. It is read each time: the app may have
    /// come or gone while this server runs.
    fn pins(&self) -> Option<HostPins> {
        self.follows_app.then(|| HostPins::runnable(self.store.home()))?
    }

    /// The kit for `extension`. The kit index names it and has its packages; the desktop app says which
    /// version, and its own list stands in for an index that cannot be read, or that has not the kit
    /// or that version of it.
    fn offer(&self, extension: &str) -> Result<Offer, String> {
        let read = self.index();
        let named = |index: &Index| index.for_extension(extension).map(|(name, _)| name.to_owned());
        let listed = read.as_ref().ok().and_then(|loaded| named(&loaded.index));
        let pinned = self.pins().and_then(|pins| {
            let name = listed.clone().or_else(|| named(&pins.index))?;
            let wanted = pins.wanted(&name)?;
            Some((pins, name, wanted))
        });
        let Some((pins, name, wanted)) = pinned else { return Ok(Offer { loaded: read?, name: listed, wanted: None }) };
        let loaded = match pins.stands_in(read.as_ref().ok(), &name, &wanted) {
            Some(own) => own,
            None => read?,
        };
        Ok(Offer { loaded, name: Some(name), wanted: Some(wanted) })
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
        let Offer { loaded, name, wanted } = self.offer(extension).map_err(|error| {
            if let Some(hint) = local_kit_hint(extension) {
                return SupplyError::new("unavailable", format!("{hint} The kit index could not be read: {error}"));
            }
            SupplyError::new(
                "unavailable",
                format!("The kit for .{extension} files is not installed, and the kit index cannot be read to install it: {error}. Try again later, or ask the person to run `kition kit install <kit>` when online."),
            )
        })?;
        let Some((name, kit)) = name.as_deref().and_then(|name| loaded.index.kit(name)) else {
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
        if let Err(why) = Store::choose(name, kit, wanted.as_ref(), &platform) {
            let ours = crate::protocol();
            let reason = if kit.versions.values().any(|entry| entry.protocol == ours) { "failed" } else { "protocol" };
            return Err(SupplyError::new(reason, format!("{} (for .{extension} files) cannot be installed: {why}. Tell the person.", kit.name)));
        }
        // The app's kit may have come since this server started, at whichever version the app has in use.
        if !(wanted.is_some() && self.store.kit(name).is_some()) {
            self.store.install(&loaded, name, wanted.as_ref()).map_err(|why| {
                SupplyError::new(
                    "unavailable",
                    format!("Installing {} (for .{extension} files) failed: {why}. Try again; if it keeps failing, tell the person.", kit.name),
                )
            })?;
        }
        let Some(stored) = self.store.kit(name) else {
            return Err(SupplyError::new("failed", format!("{} was installed and then not found in the store", kit.name)));
        };
        let installed = kept(&self.store, &stored)
            .map_err(|why| SupplyError::new("unavailable", why))?
            .ok_or_else(|| SupplyError::new("failed", format!("{} has no version in use", kit.name)))?;
        self.resources.begin(&installed.folder);
        let definition =
            KitDefinition::from_manifest_in(&installed.manifest, &installed.folder).map_err(|error| SupplyError::new("failed", error))?;
        Ok((definition, Some(installed.executable.clone())))
    }
}

/// The store for `kition mcp`: its kits, and the supply. `None` for the supply leaves on-demand
/// installs out entirely. `follows_app`: kits come at the versions the desktop app of the home wants.
pub fn for_mcp(store: Store, source: Source, resources: Resources, installs: bool, follows_app: bool) -> (Vec<Found>, Option<Arc<dyn KitSupply>>) {
    let found = installed(&store);
    if follows_app && let Some(app) = HostPins::runnable(store.home()) {
        for kit in app.overruled(&store) {
            eprintln!("kition: {} is at {}, the version you chose; {} wants {} (`{}`)", kit.name, kit.chosen, app.host, kit.wanted, kit.fix());
        }
    }
    let supply: Arc<dyn KitSupply> = Arc::new(StoreSupply::new(store, source, resources, installs, follows_app));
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
