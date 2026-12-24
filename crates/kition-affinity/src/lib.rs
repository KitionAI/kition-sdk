//! What every native Affinity document is made of (`.af`, and `.afdesign`/`.afphoto`/`.afpub` from
//! Affinity 1 and 2), for the kits that import one: the archive container, the tagged object stream
//! in `doc.dat` with typed reads of its fields, and the PNG preview Affinity embeds.
//!
//! What the objects mean (pages, shapes, paints, text, pixels) is each kit's: a kit maps the
//! [`stream::Stream`] to its own document. Layouts follow a public MIT-licensed description and were
//! checked against public documents saved by Affinity 1.x to 3.x (container versions 8 to 12); see
//! the crate README for provenance. Nothing here writes Affinity files.
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]

use std::fmt;

mod access;
pub mod container;
pub mod preview;
pub mod stream;
#[cfg(any(test, feature = "synth"))]
pub mod synth;

pub use container::{Archive, Limits, MAGIC, is_affinity};
pub use preview::{MAX_PREVIEW_BYTES, MAX_PREVIEW_DIMENSION, Preview, preview};

/// Why a file could not be read. Messages are short reasons; callers add advice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Malformed(&'static str),
    Unsupported(&'static str),
    Limit(&'static str),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(s) => write!(f, "damaged Affinity file: {s}"),
            Self::Unsupported(s) => write!(f, "unsupported Affinity file: {s}"),
            Self::Limit(s) => write!(f, "Affinity file exceeds a safety limit: {s}"),
        }
    }
}

impl std::error::Error for Error {}

#[cfg(test)]
mod tests;
