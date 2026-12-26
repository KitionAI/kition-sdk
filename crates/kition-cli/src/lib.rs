//! `kition`, the Kition command line. It holds no kit: kits are listed in a kit index (one JSON
//! file, `index.rs`), downloaded on demand into the kit store under the Kition home
//! (`~/.kition`, `store.rs`), and run from there by `kition mcp` and `kition serve`, the same
//! programs as `kition-kits-mcp` and `kition-kits serve` (`kition_kits::cli`). `kition mcp`
//! installs a kit the agent needs when it first names a file of it (`supply.rs`).
//!
//! The store is a plain folder that other programs may fill as well (Kition's desktop app): a
//! kit version is a folder `kits/<kit>/<version>/` holding `kit.json` and the kit's executable,
//! put in place by one rename. A kit's editor package (its own editor, for `kition gateway`'s page) is
//! installed beside it, `kits/<kit>/ui/<version>/` (`editors.rs`). See `docs/sdk/cli.md`.
//!
//! Without the feature `program` the library is the kit store alone, for a host that shows a person
//! the kits kept on the machine and manages them there (`shelf.rs`).

#[cfg(feature = "program")]
pub mod app_use;
pub mod editors;
pub mod fetch;
#[cfg(feature = "program")]
pub mod gateway;
pub mod home;
pub mod host_pins;
pub mod index;
#[cfg(feature = "program")]
pub mod launcher;
#[cfg(feature = "program")]
pub mod relay;
pub mod resources;
#[cfg(feature = "program")]
pub mod run;
pub mod shelf;
pub mod store;
#[cfg(feature = "program")]
pub mod supply;

/// This program's version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The Kit Process Protocol this program's hosts speak, as kit manifests and the index name it:
/// `kition-kit/1`.
pub fn protocol() -> String {
    format!("kition-kit/{}", kition_kit_process_protocol::PROTOCOL_VERSION)
}
