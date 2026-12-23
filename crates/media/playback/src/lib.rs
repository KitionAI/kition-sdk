//! Inspect and play embedded media from shared, in-memory files.
//!
//! Use [`probe`] for metadata, [`audio::decode`] for gapless interleaved samples
//! ([`audio::decode_within`] for a file from anywhere, with the longest sound it may hold),
//! and [`VideoDecoder`] for sequential frames or timestamp seeks. A host supplies
//! the playback clock and schedules work. This crate works on WebAssembly too.
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]
#![forbid(unsafe_code)]

pub mod audio;
mod clock;
pub mod probe;
pub mod video;
pub mod yuv;

use std::sync::Arc;

pub use audio::Pcm;
pub use clock::VideoClock;
pub use probe::{AudioInfo, MediaInfo, VideoInfo, probe};
pub use video::{Frame, VideoDecoder, poster_frame, poster_png};

/// Shared media bytes retained by the decoder.
pub type Bytes = Arc<Vec<u8>>;

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum MediaError {
    #[error("{0} isn't supported")]
    Unsupported(String),
    #[error("the media can't be read: {0}")]
    Corrupt(String),
    #[error("the file has no {0}")]
    Missing(&'static str),
    /// Longer than was asked for, or than there is memory for.
    #[error("the sound is too long")]
    TooLong,
}

impl From<kition_media_sound::Error> for MediaError {
    fn from(e: kition_media_sound::Error) -> Self {
        use kition_media_sound::Error;
        match e {
            Error::Unsupported(what) => MediaError::Unsupported(what),
            Error::NoTrack => MediaError::Missing("audio track we can decode"),
            Error::Corrupt(why) | Error::Packet(why) => MediaError::Corrupt(why),
            Error::Stopped => MediaError::Corrupt(e.to_string()),
        }
    }
}

pub type Result<T> = std::result::Result<T, MediaError>;

/// Container formats recognised from the first bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Container {
    /// ISO BMFF: MP4, M4A, MOV, 3GP.
    Mp4,
    /// Matroska / WebM.
    Matroska,
    Ogg,
    Wav,
    Aiff,
    Caf,
    Flac,
    Mp3,
    /// AAC in ADTS frames (`.aac`).
    Adts,
    /// Advanced Systems Format (WMA / WMV).
    Asf,
    Unknown,
}

/// The ASF header object GUID (30 26 B2 75 8E 66 CF 11 A6 D9 00 AA 00 62 CE 6C).
pub const ASF_HEADER: [u8; 16] = [0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C];

impl Container {
    pub fn sniff(b: &[u8]) -> Container {
        let at = |o: usize, m: &[u8]| b.get(o..o + m.len()) == Some(m);
        if at(4, b"ftyp") || at(4, b"moov") || at(4, b"mdat") || at(4, b"wide") || at(4, b"free") {
            Container::Mp4
        } else if at(0, &[0x1A, 0x45, 0xDF, 0xA3]) {
            Container::Matroska
        } else if at(0, b"OggS") {
            Container::Ogg
        } else if (at(0, b"RIFF") || at(0, b"RF64")) && at(8, b"WAVE") {
            Container::Wav
        } else if at(0, b"FORM") && (at(8, b"AIFF") || at(8, b"AIFC")) {
            Container::Aiff
        } else if at(0, b"caff") {
            Container::Caf
        } else if at(0, b"fLaC") {
            Container::Flac
        } else if at(0, &ASF_HEADER) {
            Container::Asf
        } else if at(0, b"ID3") {
            // ID3v2 is followed by MP3 frames (or, rarely, ADTS).
            let size = b.get(6..10).map(|s| s.iter().fold(0usize, |a, &x| (a << 7) | (x & 0x7f) as usize)).unwrap_or(0);
            match Container::sniff(b.get(10 + size..).unwrap_or(&[])) {
                Container::Adts => Container::Adts,
                _ => Container::Mp3,
            }
        } else if b.len() > 1 && b[0] == 0xFF && b[1] & 0xF0 == 0xF0 && b[1] & 0x06 == 0 {
            Container::Adts
        } else if b.len() > 1 && b[0] == 0xFF && b[1] & 0xE0 == 0xE0 && b[1] & 0x06 != 0 {
            Container::Mp3
        } else {
            Container::Unknown
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Container::Mp4 => "mp4",
            Container::Matroska => "matroska",
            Container::Ogg => "ogg",
            Container::Wav => "wav",
            Container::Aiff => "aiff",
            Container::Caf => "caf",
            Container::Flac => "flac",
            Container::Mp3 => "mp3",
            Container::Adts => "adts",
            Container::Asf => "asf",
            Container::Unknown => "unknown",
        }
    }
}
