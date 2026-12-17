//! Kit Data Model (KDM): the typed document model of the Kition kit platform (`KitModel 1.1`).
//!
//! A kit declares its document as a [`Schema`]. A [`Replica`] holds one copy of a document in a
//! plain object store, changes it only through transactions ([`Replica::transact`]), each one
//! change on the document's line of changes, and passes its changes to other replicas of the
//! same session ([`Replica::export_changes`], [`Replica::import_changes`]) in order. What a kit
//! writes into a person's file is its content ([`Replica::content_snapshot`], read back by
//! [`Replica::load`]; data model 7.4).

#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

pub mod asset;
pub mod batch;
mod changes;
pub mod color;
pub mod comment;
pub mod conformance;
mod content;
pub mod diff;
mod error;
pub mod footprint;
mod ids;
pub mod link;
pub mod live_port;
mod marks;
mod merge;
pub mod named;
mod origin;
mod overlay;
pub mod projection;
mod read;
mod replica;
pub mod reread;
mod schema;
mod store;
pub mod testing;
pub mod tick;
pub mod time;
pub mod tool_ids;
mod tx;
mod value;
pub mod words;

pub use changes::{Changes, MapWrites};
pub use error::{KdmError, Result};
pub use ids::{ActorId, DocId, NodeRef, ObjectId};
pub use marks::TextRun;
pub use merge::{MergeAt, MergeConflict};
pub use origin::{Origin, OriginKind, UndoScope};
pub use replica::{DraftMerge, Replica, TreeEntry, UndoOutcome, UndoTouch, Version};
pub use schema::{
    AgentName, AgentNamesBy, Expand, FieldDef, FieldKind, KDM_VERSION, MarkDef, NumberLimits, OWN_ID, Precision, PrefixBy, ProjectedCommand,
    ReadOnlyWhen, SHARED_TYPES, Schema, StructuralConsequence, ToolIdDef, TypeDef, UNITS, UnitDef, ValueFormat, ValueKind, is_shared_type_name,
};
pub use tx::Tx;
