//! Decoding the sound of media files, in one place for everything that plays or renders one:
//! `kition-media-playback` has a whole file decoded at once, `kition-media-codecs` single packets of a
//! film from anywhere in it.
//!
//! - [`Coded`]: how a track is coded, taken from what an MP4, QuickTime or Matroska file says of it, and
//!   the [`PacketDecoder`] for it. A kind of sound that is added here is one both can decode.
//! - [`FileReader`]: files of sound alone (MP3, FLAC, WAV, AIFF, CAF, AAC in ADTS, FLAC and Vorbis in
//!   Ogg), packet after packet.
//! - [`times`]: where the packets of a film belong. [`streams`]: AAC in ADTS and LATM. [`pcm`]: samples
//!   that are not compressed.
//!
//! What belongs to a container stays with its reader: the edit of an MP4, and what Ogg and Matroska say an
//! encoder added to Opus.
//!
//! AAC, Opus and AC-3 have decoders of our own; the others, and the readers of [`FileReader`], are those
//! of symphonia (MPL-2.0, used unmodified). It gets to see only what [`claims`] let through, and where it
//! stops at something else, that is an error of the file ([`guarded`]).

#![forbid(unsafe_code)]
#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable))]

pub mod claims;
mod coded;
mod decoder;
mod file;
pub mod pcm;
pub mod streams;
pub mod times;

pub use coded::{Codec, Coded};
pub use decoder::{Aac, OPUS_PRE_ROLL, OPUS_RATE, PacketDecoder, aac_output_rate};
pub use file::{FileInfo, FileReader, inspect};

/// Why a sound is not decoded.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    /// Nothing here decodes it.
    #[error("{0}")]
    Unsupported(String),
    /// The file is not what it says.
    #[error("{0}")]
    Corrupt(String),
    /// One packet cannot be decoded; those after it may be.
    #[error("{0}")]
    Packet(String),
    /// A file of sound without any that can be decoded.
    #[error("no audio track we can decode")]
    NoTrack,
    /// A reader or decoder that is not ours stopped at something it did not expect.
    #[error("the sound is not as its header says")]
    Stopped,
}

pub type Result<T> = std::result::Result<T, Error>;

/// Runs a reader or decoder that is not ours. In a page nothing catches it: there only [`claims`] helps.
pub fn guarded<T, E: From<Error>>(run: impl FnOnce() -> std::result::Result<T, E>) -> std::result::Result<T, E> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or_else(|_| Err(Error::Stopped.into()))
}
