//! Timeline interchange: import and export of
//!
//! - **CMX 3600 EDL** (`.edl`) with the common comment extensions (`* FROM CLIP NAME:`,
//!   `* SOURCE FILE:`, `* LOC:`), `M2` speed lines, dissolves, wipes, key events, audio channels and
//!   drop-frame timecode ([`edl`]);
//! - **Final Cut Pro 7 XML** (`xmeml` v4/v5) ([`fcp7`]);
//! - **FCPXML** 1.9–1.11 ([`fcpxml`]);
//! - **OpenTimelineIO** JSON (`.otio`) ([`otio`]);
//! - **AAF** (`.aaf`, Edit Protocol, structured storage) ([`aaf`]);
//! - **OMF Interchange 2.0** (`.omf`, Bento) for audio post ([`omf`]).
//!
//! Every format reads into and writes from a [`Timeline`] (`kition-media-timeline`), which a kit
//! maps its own document to and from. A reader returns a standalone timeline whose ids it counted
//! from 1 in document order, plus a [`Report`] of everything that could not be represented
//! (unknown effects, speed ramps, …); it asks the kit's [`Catalog`] what the effects it finds are.
//! A writer takes a sequence of a timeline with the kit's own ids and never fails on unsupported
//! features either; it records them in the report instead. Both name the product they write as or
//! read for by its [`Producer`].
//!
//! AAF and OMF can embed or consolidate audio: [`essence::audio_needs`] lists what the caller has
//! to render, and [`essence::MediaOptions`] passes the result back in.
//!
//! All time math is exact on [`kition_media_time::Tick`]s: document frame counts, SMPTE timecode and
//! rational seconds (`1001/24000s`) map onto ticks without rounding for every broadcast rate.
//!
//! No file I/O: media references are strings (absolute paths, or paths resolved against the
//! `base_dir` passed to the reader).

#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable))]

pub mod aaf;
pub mod edl;
pub mod essence;
pub mod fcp7;
pub mod fcpxml;
pub mod omf;
pub mod otio;

mod common;
mod comp;
pub mod wav;
mod xml;

use kition_media_time::FrameRate;
use kition_media_timeline::{Catalog, Producer, Timeline};
use serde::{Deserialize, Serialize};

pub use common::{file_url_to_path, path_to_file_url, resolve_path};
pub use comp::ExtractedMedia;

/// An interchange format.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Format {
    /// CMX 3600 edit decision list.
    Edl,
    /// Final Cut Pro 7 XML interchange (`xmeml`).
    Fcp7Xml,
    /// Final Cut Pro X XML (1.9–1.11).
    Fcpxml,
    /// OpenTimelineIO JSON.
    Otio,
    /// Advanced Authoring Format (AAF Edit Protocol, structured storage).
    Aaf,
    /// OMF Interchange 2.0 (Bento container).
    Omf,
}

impl Format {
    pub const ALL: [Format; 6] = [Format::Edl, Format::Fcp7Xml, Format::Fcpxml, Format::Otio, Format::Aaf, Format::Omf];

    pub fn name(self) -> &'static str {
        match self {
            Format::Edl => "CMX 3600 EDL",
            Format::Fcp7Xml => "Final Cut Pro XML",
            Format::Fcpxml => "FCPXML",
            Format::Otio => "OpenTimelineIO",
            Format::Aaf => "AAF",
            Format::Omf => "OMF",
        }
    }

    /// Default file extension (without the dot).
    pub fn extension(self) -> &'static str {
        match self {
            Format::Edl => "edl",
            Format::Fcp7Xml => "xml",
            Format::Fcpxml => "fcpxml",
            Format::Otio => "otio",
            Format::Aaf => "aaf",
            Format::Omf => "omf",
        }
    }

    /// Format for a file extension (case-insensitive, with or without the dot). `.xml` is ambiguous
    /// between xmeml and FCPXML; use [`detect`] when the bytes are available.
    pub fn from_extension(ext: &str) -> Option<Format> {
        match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
            "edl" => Some(Format::Edl),
            "xml" => Some(Format::Fcp7Xml),
            "fcpxml" | "fcpxmld" => Some(Format::Fcpxml),
            "otio" => Some(Format::Otio),
            "aaf" => Some(Format::Aaf),
            "omf" | "omfi" => Some(Format::Omf),
            _ => None,
        }
    }
}

/// Sniff the format of a document from its bytes, using the file extension as a hint.
pub fn detect(bytes: &[u8], extension: Option<&str>) -> Option<Format> {
    if aaf::sniff(bytes) {
        return Some(Format::Aaf);
    }
    if omf::sniff(bytes) && extension.is_none_or(|e| matches!(Format::from_extension(e), None | Some(Format::Omf))) {
        return Some(Format::Omf);
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]);
    let head = head.trim_start_matches('\u{feff}').trim_start();
    if head.starts_with('<') {
        if head.contains("<xmeml") {
            return Some(Format::Fcp7Xml);
        }
        if head.contains("<fcpxml") {
            return Some(Format::Fcpxml);
        }
        return extension.and_then(Format::from_extension).filter(|f| matches!(f, Format::Fcp7Xml | Format::Fcpxml));
    }
    if head.starts_with('{') {
        if head.contains("\"OTIO_SCHEMA\"") {
            return Some(Format::Otio);
        }
        return extension.and_then(Format::from_extension).filter(|f| *f == Format::Otio);
    }
    if edl::looks_like_edl(head) {
        return Some(Format::Edl);
    }
    extension.and_then(Format::from_extension).filter(|f| *f == Format::Edl)
}

/// Error from an importer or exporter. Unsupported *features* never error; they go in the [`Report`].
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("{format} parse error: {message}")]
    Parse { format: &'static str, message: String },
    #[error("the document contains no timeline")]
    Empty,
    #[error("no sequence {0} in the timeline")]
    NoSequence(u64),
    #[error("{0}")]
    Other(String),
}

impl Error {
    pub(crate) fn parse(format: Format, message: impl Into<String>) -> Error {
        Error::Parse { format: format.name(), message: message.into() }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// Severity of a report entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Level {
    /// Informational (an assumption the importer made).
    Info,
    /// Something was dropped or approximated.
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportEntry {
    pub level: Level,
    pub message: String,
    /// How many times this message occurred.
    pub count: u32,
}

/// What an import/export could not represent exactly. Identical messages are merged with a count.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Report {
    pub entries: Vec<ReportEntry>,
}

impl Report {
    pub fn push(&mut self, level: Level, message: impl Into<String>) {
        let message = message.into();
        if let Some(e) = self.entries.iter_mut().find(|e| e.level == level && e.message == message) {
            e.count += 1;
        } else {
            self.entries.push(ReportEntry { level, message, count: 1 });
        }
    }
    pub fn warn(&mut self, message: impl Into<String>) {
        self.push(Level::Warning, message);
    }
    pub fn info(&mut self, message: impl Into<String>) {
        self.push(Level::Info, message);
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    pub fn warnings(&self) -> impl Iterator<Item = &ReportEntry> {
        self.entries.iter().filter(|e| e.level == Level::Warning)
    }
    pub fn has_warnings(&self) -> bool {
        self.warnings().next().is_some()
    }
    /// Whether any entry contains `needle` (case-insensitive).
    pub fn mentions(&self, needle: &str) -> bool {
        let n = needle.to_ascii_lowercase();
        self.entries.iter().any(|e| e.message.to_ascii_lowercase().contains(&n))
    }
}

impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for e in &self.entries {
            let lvl = match e.level {
                Level::Info => "info",
                Level::Warning => "warning",
            };
            if e.count > 1 {
                writeln!(f, "{lvl}: {} (×{})", e.message, e.count)?;
            } else {
                writeln!(f, "{lvl}: {}", e.message)?;
            }
        }
        Ok(())
    }
}

/// Import options beyond the defaults of [`import`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ImportOptions {
    /// Directory relative media paths are resolved against (normally the document's directory).
    pub base_dir: Option<String>,
    /// EDLs carry no frame rate: the rate to interpret timecode at (default: guessed, 29.97 for
    /// drop-frame lists, else 24 unless frame fields show otherwise).
    pub edl_frame_rate: Option<FrameRate>,
    /// Name for documents without a title (EDL without `TITLE:`).
    pub name: Option<String>,
}

/// Import a document. `base_dir` resolves relative media paths.
pub fn import(bytes: &[u8], format: Format, base_dir: Option<&str>, producer: &Producer, catalog: &dyn Catalog) -> Result<(Timeline, Report)> {
    import_with(bytes, format, &ImportOptions { base_dir: base_dir.map(str::to_string), ..Default::default() }, producer, catalog)
}

/// Import a document with explicit options. The timeline's `sequences` lists its top-level
/// sequences, in document order (nested sequences are items too but not listed there).
///
/// AAF and OMF documents may embed audio: [`aaf::import`] / [`omf::import`] also return it.
pub fn import_with(bytes: &[u8], format: Format, opts: &ImportOptions, producer: &Producer, catalog: &dyn Catalog) -> Result<(Timeline, Report)> {
    if matches!(format, Format::Aaf | Format::Omf) {
        let (imported, extracted, mut report) =
            if format == Format::Aaf { aaf::import(bytes, opts, producer, catalog)? } else { omf::import(bytes, opts, producer, catalog)? };
        if !extracted.is_empty() {
            report.warn(format!("{} embedded audio file(s) were not extracted", extracted.len()));
        }
        return Ok((imported, report));
    }
    let text = decode_text(bytes);
    let mut report = Report::default();
    let imported = match format {
        Format::Edl => edl::import(&text, opts, producer, catalog, &mut report)?,
        Format::Fcp7Xml => fcp7::import(&text, opts, producer, catalog, &mut report)?,
        Format::Fcpxml => fcpxml::import(&text, opts, producer, catalog, &mut report)?,
        Format::Otio => otio::import(&text, opts, producer, catalog, &mut report)?,
        Format::Aaf | Format::Omf => return Err(Error::Other("AAF / OMF are binary documents".into())),
    };
    Ok((imported, report))
}

fn decode_text(bytes: &[u8]) -> String {
    // UTF-8 (with or without BOM); fall back to Latin-1 for old EDLs.
    let b = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => b.iter().map(|&c| c as char).collect(),
    }
}

/// How EDL reel names are derived from media.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReelMode {
    /// From the media file name (without extension), sanitised and truncated.
    #[default]
    FileName,
    /// From the clip name.
    ClipName,
    /// Every event uses reel `AX` (clip names/source files identify the media in comments).
    Ax,
}

/// EDL export options.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EdlOptions {
    /// Video track to export (0 = V1). `None` exports audio only.
    pub video_track: Option<usize>,
    /// Audio tracks to include (0 = A1); at most four (A, A2, A3, A4).
    pub audio_tracks: Vec<usize>,
    pub reel_mode: ReelMode,
    /// Maximum reel name length: 8 (strict CMX 3600) or 32 (extended).
    pub reel_len: usize,
    /// Write `* FROM CLIP NAME:` / `* TO CLIP NAME:` comments.
    pub clip_names: bool,
    /// Write `* SOURCE FILE:` comments.
    pub source_files: bool,
    /// Write `* EFFECT NAME:` comments for transitions.
    pub effect_names: bool,
    /// Write sequence markers as `* LOC:` comments.
    pub markers: bool,
}

impl Default for EdlOptions {
    fn default() -> Self {
        Self {
            video_track: Some(0),
            audio_tracks: vec![0, 1, 2, 3],
            reel_mode: ReelMode::FileName,
            reel_len: 8,
            clip_names: true,
            source_files: true,
            effect_names: true,
            markers: true,
        }
    }
}

/// FCPXML document version to write.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum FcpxmlVersion {
    V1_9,
    #[default]
    V1_10,
    V1_11,
}

impl FcpxmlVersion {
    pub fn as_str(self) -> &'static str {
        match self {
            FcpxmlVersion::V1_9 => "1.9",
            FcpxmlVersion::V1_10 => "1.10",
            FcpxmlVersion::V1_11 => "1.11",
        }
    }
}

/// Export options.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExportOptions {
    /// Write media paths relative to this directory where possible (EDL `SOURCE FILE`, OTIO
    /// `target_url`). XML formats always use absolute `file://` URLs for absolute paths.
    pub relative_to: Option<String>,
    /// Document/title name (default: the sequence name).
    pub name: Option<String>,
    pub edl: EdlOptions,
    /// `xmeml` version attribute (4 or 5).
    pub xmeml_version: u32,
    pub fcpxml_version: FcpxmlVersion,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self { relative_to: None, name: None, edl: EdlOptions::default(), xmeml_version: 4, fcpxml_version: FcpxmlVersion::default() }
    }
}

/// Export `sequence` of `timeline` (and the media and nested sequences it uses).
pub fn export(timeline: &Timeline, sequence: u64, format: Format, opts: &ExportOptions, producer: &Producer) -> Result<(Vec<u8>, Report)> {
    if timeline.sequence(sequence).is_none() {
        return Err(Error::NoSequence(sequence));
    }
    if format == Format::Aaf {
        return aaf::export(timeline, sequence, &aaf::AafOptions { name: opts.name.clone(), ..Default::default() }, producer);
    }
    if format == Format::Omf {
        return omf::export(timeline, sequence, &omf::OmfOptions { name: opts.name.clone(), ..Default::default() }, producer);
    }
    let mut report = Report::default();
    let text = match format {
        Format::Edl => edl::export(timeline, sequence, opts, &mut report)?,
        Format::Fcp7Xml => fcp7::export(timeline, sequence, opts, producer, &mut report)?,
        Format::Fcpxml => fcpxml::export(timeline, sequence, opts, producer, &mut report)?,
        Format::Otio => otio::export(timeline, sequence, opts, producer, &mut report)?,
        Format::Aaf | Format::Omf => return Err(Error::Other("AAF / OMF are binary documents".into())),
    };
    Ok((text.into_bytes(), report))
}

/// An EDL per video track: `(suggested suffix, document)` for every non-empty video track
/// (`"V1"`, `"V2"`, …). Audio tracks go in the V1 list.
pub fn export_edl_per_track(timeline: &Timeline, sequence: u64, opts: &ExportOptions) -> Result<(Vec<(String, Vec<u8>)>, Report)> {
    let seq = timeline.sequence(sequence).ok_or(Error::NoSequence(sequence))?;
    let mut report = Report::default();
    let mut out = Vec::new();
    for (i, t) in seq.video_tracks.iter().enumerate() {
        if t.clips.is_empty() {
            continue;
        }
        let mut o = opts.clone();
        o.edl.video_track = Some(i);
        if !out.is_empty() {
            o.edl.audio_tracks.clear();
        }
        let text = edl::export(timeline, sequence, &o, &mut report)?;
        out.push((format!("V{}", i + 1), text.into_bytes()));
    }
    if out.is_empty() {
        let text = edl::export(timeline, sequence, opts, &mut report)?;
        out.push(("V1".into(), text.into_bytes()));
    }
    Ok((out, report))
}
