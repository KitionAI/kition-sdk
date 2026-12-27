#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]
//! The Kition document file (`KitModel` M25 to M27, `docs/platform/sets/model.md`): the file a kit
//! writes when its own format embeds its model. A ZIP whose entries are, in this order,
//!
//! | Entry | Compression | Content |
//! | --- | --- | --- |
//! | `mimetype` | STORE, first, no extra field | the ASCII bytes of the format's media type ([`Format::media_type`]) |
//! | `meta.json` | DEFLATE | [`Meta`], pretty-printed |
//! | `content.json` | DEFLATE (level 6) | the document's content in the KDM content encoding, its state and nothing else |
//!
//! Then every other entry the file had, byte for byte ([`Container::extra`]). The file holds no
//! asset bytes (a picture is an asset reference, M30), no history, no view state, no time: the
//! same parts are the same bytes. This crate knows bytes only: what `content.json` holds is the
//! KDM's business.
//!
//! A self-contained file carries copies of assets, as entries `assets/<sha256>` (asset standard,
//! K3). One whose content is packed already (an MP3, a PNG, a movie: told by its first bytes) is
//! stored, every other one is deflated. A recording or a mesh is far larger than the document, so
//! while a document is open a save does not compress it again: [`Format::write_over`] is given what
//! the last save wrote ([`Written`]) and takes the packed bytes of the assets from there. A kit keeps
//! only those bytes, and as many as it can afford ([`Written::take_bytes`]). Nothing is
//! taken from a file that was read: how its entries were packed cannot be told from it, and the same
//! document is the same bytes whatever file it came from. So the first save after an open compresses
//! every asset that is not stored.
//!
//! The reader refuses, opening nothing and never panicking: a first entry that is not a stored
//! `mimetype` holding the format's media type, or a `meta.json` that names another format
//! ([`ContainerError::NotOurs`]); a missing `meta.json` or `content.json`, an entry name with
//! `..` or `.` as a component, `\`, a leading `/`, a drive letter or a NUL, duplicate names,
//! encrypted entries, ZIP64, more than [`MAX_ENTRIES`] entries, an entry over [`MAX_ENTRY_BYTES`]
//! or a whole archive over [`MAX_TOTAL_BYTES`] uncompressed, a `meta.json` deflated more than
//! [`MAX_META_RATIO`]:1, an entry whose size is not its header's ([`ContainerError::Damaged`]); a
//! newer `formatVersion` ([`ContainerError::TooNew`]).
//!
//! A kit declares its format once and calls [`Format::read`] and [`Format::write`]:
//!
//! ```
//! use kition_container::{Container, Format, Meta};
//!
//! const KSLIDE: Format = Format {
//!     media_type: "application/vnd.kition.slide+zip",
//!     name: "kition.slide",
//!     kit: "kit.slide",
//!     product: "Kition Slide",
//!     not_ours: "not-a-slide",
//!     too_new: "too-new",
//! };
//!
//! let file = Container { meta: Meta { kdm: 1, schema_version: 1, doc_id: "d".into(), ..Meta::default() }, content: b"{}".to_vec(), extra: Vec::new() };
//! let bytes = KSLIDE.write(&file).unwrap();
//! assert!(KSLIDE.is_container(&bytes));
//! assert_eq!(KSLIDE.read(&bytes).unwrap().content, b"{}");
//! ```
//!
//! What stays in a kit: checks of its own on top of these (refusing an earlier layout it no longer
//! reads, refusing entries it reserves), saving a file to disk (atomic replacement, autosave),
//! keeping the [`Written`] of the last save for the next one while a document is open, and whatever
//! its `content.json` holds.

use std::collections::HashSet;
use std::io::{Cursor, Read, Write};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

/// The container version this build writes and reads (`meta.json`'s `formatVersion`).
pub const FORMAT_VERSION: u32 = 1;
/// More entries than this and the file is refused.
pub const MAX_ENTRIES: usize = 100_000;
/// The largest uncompressed entry.
pub const MAX_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
/// The largest uncompressed archive.
pub const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// The largest deflate ratio `meta.json` may have.
pub const MAX_META_RATIO: u64 = 100;

/// The first entry's name.
pub const MIMETYPE: &str = "mimetype";
/// The description's entry.
pub const META: &str = "meta.json";
/// The content's entry.
pub const CONTENT: &str = "content.json";
/// The folder of the assets a self-contained file carries, each named by its SHA-256 (asset
/// standard, K3).
pub const ASSETS: &str = "assets/";
/// The DEFLATE level of `content.json`: fixed, so the same content is the same bytes for one build.
const CONTENT_LEVEL: i64 = 6;

/// A kit's file format: what its files are called inside and how its errors are named.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    /// The media type, the `mimetype` entry's bytes: `application/vnd.kition.<name>+zip`, as the
    /// kit declares the format in `kit.json`.
    pub media_type: &'static str,
    /// `meta.json`'s `format`: `kition.slide`.
    pub name: &'static str,
    /// `meta.json`'s `kit`, the kit's id: `kit.slide`.
    pub kit: &'static str,
    /// The product, for messages: `Kition Slide`.
    pub product: &'static str,
    /// The code of [`ContainerError::NotOurs`]: `not-a-slide`.
    pub not_ours: &'static str,
    /// The code of [`ContainerError::TooNew`]: `too-new`.
    pub too_new: &'static str,
}

/// Why bytes are not a readable file of a format. `Display` writes the error's code first
/// (`not-a-slide: …`, `damaged: …`, `too-new: …`).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ContainerError {
    /// Not a file of this format at all: no `mimetype` first entry naming its media type, or a
    /// `meta.json` that names another format.
    #[error("{code}: {message}")]
    NotOurs { code: &'static str, message: String },
    /// A file of this format that is broken or breaks a limit.
    #[error("damaged: {0}")]
    Damaged(String),
    /// Written by a newer build: its `formatVersion` is `version`.
    #[error("{code}: the file is from a newer {product} (format {version}); please update")]
    TooNew { code: &'static str, product: &'static str, version: u32 },
}

/// `meta.json`: what identifies and describes the content, nothing that changes with a save (no
/// time, no counter, no version of the writer). Written with its keys in this order.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    /// The format's name ([`Format::name`]); set by [`Format::write`].
    pub format: String,
    /// The container version ([`FORMAT_VERSION`]); set by [`Format::write`].
    pub format_version: u32,
    /// The kit the file is for ([`Format::kit`]); set by [`Format::write`].
    pub kit: String,
    /// The KDM version, a copy for hosts that do not load the KDM.
    pub kdm: u32,
    /// The document's minimum schema version, a copy.
    pub schema_version: u32,
    /// The KDM document id, a copy (so a host can index the file without the engine).
    pub doc_id: String,
}

/// The parts of a file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Container {
    pub meta: Meta,
    /// `content.json`: the KDM content (`KdmState::content_snapshot`).
    pub content: Vec<u8>,
    /// Entries this build does not know, by name, kept byte for byte and written back in order.
    pub extra: Vec<(String, Vec<u8>)>,
}

/// What [`Format::write_parts`] writes: a [`Container`] whose parts stay where they are. A recording
/// or a mesh is in the document's memory already, and a file of it is one more.
#[derive(Clone, Copy, Debug)]
pub struct Parts<'a> {
    pub meta: &'a Meta,
    pub content: &'a [u8],
    /// As [`Container::extra`].
    pub extra: &'a [(&'a str, &'a [u8])],
}

/// A file [`Format::write_over`] wrote. The next save of the document is given it and takes the
/// packed bytes of the assets that did not change from it. Only this crate makes one, so every byte
/// in it was packed by this build, from content it was given.
#[derive(Clone)]
pub struct Written {
    bytes: Vec<u8>,
    /// The assets [`Written::take_bytes`] kept, as an archive of their own. The saves after it that
    /// take all of them from it have the same one.
    kept: Option<Arc<Vec<u8>>>,
    compressed: usize,
}

impl Written {
    /// The file; nothing once it is taken ([`Written::take_bytes`]).
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// The file, moved out. What stays here is what the next save takes from it: the assets that had
    /// to be compressed, packed as they are, as long as they are at most `most` bytes together. One
    /// that is past it is compressed by the next save again.
    pub fn take_bytes(&mut self, most: usize) -> Vec<u8> {
        let bytes = std::mem::take(&mut self.bytes);
        if self.kept.as_ref().is_none_or(|kept| kept.len() > most) {
            self.kept = compressed_assets(&bytes, most).map(Arc::new);
        }
        bytes
    }

    /// How many bytes [`Written::take_bytes`] left here.
    pub fn kept(&self) -> usize {
        self.kept.as_ref().map_or(0, |kept| kept.len())
    }

    /// The file, for a caller that does not save over it.
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// How many of its [`Container::extra`] entries this save compressed: none of those that are
    /// stored, and none it took from the save before it.
    pub fn compressed(&self) -> usize {
        self.compressed
    }
}

impl std::fmt::Debug for Written {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Written").field("len", &self.bytes.len()).field("kept", &self.kept()).finish()
    }
}

impl Format {
    /// Whether `bytes` start like a file of this format: a ZIP whose first local entry is a stored
    /// `mimetype` holding the media type (the ODF and EPUB check, without unzipping).
    pub fn is_container(&self, bytes: &[u8]) -> bool {
        self.first_entry_is_mimetype(bytes).is_ok()
    }

    fn not_ours(&self, message: impl Into<String>) -> ContainerError {
        ContainerError::NotOurs { code: self.not_ours, message: message.into() }
    }

    fn first_entry_is_mimetype(&self, bytes: &[u8]) -> Result<(), String> {
        let at = |range: std::ops::Range<usize>| bytes.get(range).ok_or_else(|| "too short".to_owned());
        if at(0..4)? != b"PK\x03\x04" {
            return Err("not a ZIP archive".into());
        }
        let u16_at = |i: usize| -> Result<u16, String> {
            at(i..i + 2).map(|b| u16::from_le_bytes([b.first().copied().unwrap_or(0), b.get(1).copied().unwrap_or(0)]))
        };
        let u32_at = |i: usize| -> Result<u32, String> {
            at(i..i + 4).map(|b| {
                let byte = |n: usize| b.get(n).copied().unwrap_or(0);
                u32::from_le_bytes([byte(0), byte(1), byte(2), byte(3)])
            })
        };
        if u16_at(8)? != 0 {
            return Err("the mimetype entry is compressed".into());
        }
        let (name_len, extra_len) = (usize::from(u16_at(26)?), usize::from(u16_at(28)?));
        if at(30..30 + name_len)? != MIMETYPE.as_bytes() {
            return Err("the first entry is not mimetype".into());
        }
        if extra_len != 0 {
            return Err("the mimetype entry has an extra field".into());
        }
        let size = usize::try_from(u32_at(18)?).map_err(|_| "size".to_owned())?;
        let start = 30 + name_len;
        if at(start..start.saturating_add(size))? != self.media_type.as_bytes() {
            return Err(format!("the mimetype is not a {} file's", self.product));
        }
        Ok(())
    }

    /// Reads a file's parts. Never writes, never panics on bad input.
    pub fn read(&self, bytes: &[u8]) -> Result<Container, ContainerError> {
        self.first_entry_is_mimetype(bytes).map_err(|message| self.not_ours(message))?;
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| damaged(error.to_string()))?;
        if zip.len() > MAX_ENTRIES {
            return Err(damaged(format!("{} entries (at most {MAX_ENTRIES})", zip.len())));
        }
        // The archive holds one entry a name, the last one: a file with two is ambiguous.
        if zip.has_duplicate_names() {
            return Err(damaged("an entry name appears twice"));
        }
        // A ZIP64 archive has a ZIP64 end record, found by its locator before the end record.
        if uses_zip64(bytes) {
            return Err(damaged("ZIP64 archives are not read"));
        }
        let mut names = HashSet::new();
        let mut total = 0u64;
        let mut entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(zip.len());
        for index in 0..zip.len() {
            let file = zip.by_index_raw(index).map_err(|error| damaged(error.to_string()))?;
            let name = file.name().map_err(|error| damaged(error.to_string()))?.into_owned();
            if !safe_name(&name) {
                return Err(damaged(format!("unsafe entry name {name:?}")));
            }
            if !names.insert(name.clone()) {
                return Err(damaged(format!("{name} appears twice")));
            }
            if file.encrypted() {
                return Err(damaged(format!("{name} is encrypted")));
            }
            let size = file.size();
            packed_fits(&name, size, file.compressed_size())?;
            total = total.saturating_add(size);
            if total > MAX_TOTAL_BYTES {
                return Err(damaged("the archive is too large"));
            }
            drop(file);
            let mut file = zip.by_index(index).map_err(|error| damaged(format!("{name}: {error}")))?;
            let mut data = Vec::with_capacity(usize::try_from(size).unwrap_or(0).min(1 << 24));
            // `take` guards against a header that lies about the size.
            (&mut file).take(MAX_ENTRY_BYTES + 1).read_to_end(&mut data).map_err(|error| damaged(format!("{name}: {error}")))?;
            if data.len() as u64 != size {
                return Err(damaged(format!("{name}: the size does not match its header")));
            }
            entries.push((name, data));
        }
        let mut meta_bytes = None;
        let mut content = None;
        let mut extra = Vec::new();
        for (name, data) in entries {
            if name == MIMETYPE {
                continue;
            }
            if name == META {
                meta_bytes = Some(data);
            } else if name == CONTENT {
                content = Some(data);
            } else {
                extra.push((name, data));
            }
        }
        let meta_bytes = meta_bytes.ok_or_else(|| damaged("no meta.json"))?;
        let raw: serde_json::Value = serde_json::from_slice(&meta_bytes).map_err(|error| damaged(format!("meta.json: {error}")))?;
        if raw.get("format").and_then(serde_json::Value::as_str) != Some(self.name) {
            return Err(self.not_ours(format!("meta.json does not name {}", self.name)));
        }
        if let Some(version) = raw.get("formatVersion").and_then(serde_json::Value::as_u64)
            && version > u64::from(FORMAT_VERSION)
        {
            return Err(ContainerError::TooNew { code: self.too_new, product: self.product, version: u32::try_from(version).unwrap_or(u32::MAX) });
        }
        let meta: Meta = serde_json::from_value(raw).map_err(|error| damaged(format!("meta.json: {error}")))?;
        let content = content.ok_or_else(|| damaged("no content.json"))?;
        Ok(Container { meta, content, extra })
    }

    /// Writes a file: the entries in the order of the crate docs, unknown entries last, in their
    /// order (an unsafe name, or one of the three entries above, is left out). `meta.format`,
    /// `meta.formatVersion` and `meta.kit` are set here. The same parts give the same bytes: every
    /// entry carries the ZIP's fixed date (1980-01-01). Parts over the limits a reader keeps
    /// ([`MAX_ENTRY_BYTES`], also once packed, [`MAX_TOTAL_BYTES`], [`MAX_META_RATIO`], and the 65,534
    /// entries that need no ZIP64) or two under one name are an error: the file would not open again.
    pub fn write(&self, container: &Container) -> Result<Vec<u8>, ContainerError> {
        self.write_over(container, None).map(Written::into_bytes)
    }

    /// [`Format::write`], for a document that is saved more than once while it is open: `previous`
    /// is what its last save wrote (None at the first one). An asset ([`ASSETS`]) in it with the same
    /// content is copied as it is packed there and not compressed again, so the recordings and meshes
    /// that did not change cost a save one unpacking, to compare them, and one copy. The file is the
    /// one [`Format::write`] writes, byte for byte.
    pub fn write_over(&self, container: &Container, previous: Option<&Written>) -> Result<Written, ContainerError> {
        let extra: Vec<(&str, &[u8])> = container.extra.iter().map(|(name, bytes)| (name.as_str(), bytes.as_slice())).collect();
        self.write_parts(Parts { meta: &container.meta, content: &container.content, extra: &extra }, previous)
    }

    /// [`Format::write_over`], of parts that are borrowed.
    pub fn write_parts(&self, parts: Parts<'_>, previous: Option<&Written>) -> Result<Written, ContainerError> {
        let io = |error: std::io::Error| damaged(error.to_string());
        let zip_io = |error: zip::result::ZipError| damaged(error.to_string());
        let mut meta = parts.meta.clone();
        meta.format = self.name.to_owned();
        meta.format_version = FORMAT_VERSION;
        meta.kit = self.kit.to_owned();
        let known = |name: &str| name == MIMETYPE || name == META || name == CONTENT;
        let extra: Vec<(&str, &[u8])> = parts.extra.iter().copied().filter(|(name, _)| safe_name(name) && !known(name)).collect();
        let json = serde_json::to_vec_pretty(&meta).map_err(|error| damaged(error.to_string()))?;
        let known_sizes = [(MIMETYPE, self.media_type.len()), (META, json.len()), (CONTENT, parts.content.len())];
        fits(known_sizes.into_iter().chain(extra.iter().map(|(name, bytes)| (*name, bytes.len()))))?;
        let mut out = Cursor::new(Vec::new());
        // The entries compressed here, those of them that are assets, and the assets taken from `previous`.
        let (mut compressed, mut anew, mut taken) = (0, 0, 0);
        let kept = previous.and_then(|previous| previous.kept.as_ref());
        let all;
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            // The fixed date and system whatever features and target the zip crate is built with:
            // the same parts are the same bytes.
            let fixed = zip::write::SimpleFileOptions::default().last_modified_time(zip::DateTime::default()).system(zip::System::Unix);
            let stored = fixed.compression_method(zip::CompressionMethod::Stored);
            let deflate = fixed.compression_method(zip::CompressionMethod::Deflated);
            zip.start_file(MIMETYPE, stored).map_err(zip_io)?;
            zip.write_all(self.media_type.as_bytes()).map_err(io)?;
            zip.start_file(META, deflate).map_err(zip_io)?;
            zip.write_all(&json).map_err(io)?;
            zip.start_file(CONTENT, deflate.compression_level(Some(CONTENT_LEVEL))).map_err(zip_io)?;
            zip.write_all(parts.content).map_err(io)?;
            let from = kept.map(|kept| kept.as_slice()).or_else(|| previous.map(Written::bytes));
            let mut held = from.and_then(|from| zip::ZipArchive::new(Cursor::new(from)).ok());
            for (name, bytes) in extra {
                let asset = name.starts_with(ASSETS);
                if asset && is_packed(bytes) {
                    zip.start_file(name, stored).map_err(zip_io)?;
                    zip.write_all(bytes).map_err(io)?;
                    continue;
                }
                if let Some(entry) = held.as_mut().and_then(|held| held_asset(held, name, bytes)) {
                    zip.raw_copy_file_touch(entry, zip::DateTime::default(), Some(ENTRY_MODE)).map_err(zip_io)?;
                    taken += 1;
                    continue;
                }
                #[cfg(test)]
                tests::COMPRESSED.with_borrow_mut(|names| names.push(name.to_owned()));
                compressed += 1;
                anew += usize::from(asset);
                zip.start_file(name, deflate).map_err(zip_io)?;
                zip.write_all(bytes).map_err(io)?;
            }
            // All that was kept is in this file too, and no other asset like it: it is what this one keeps.
            all = anew == 0 && held.is_some_and(|held| held.len() == taken);
            zip.finish().map_err(zip_io)?;
        }
        let bytes = out.into_inner();
        opens_again(&bytes)?;
        Ok(Written { bytes, kept: kept.filter(|_| all).cloned(), compressed })
    }
}

/// Whether an asset's content is in a format that packs it, by its first bytes: compressing it again
/// takes its time and hardly makes it smaller. Told from the content alone, so the same document is
/// the same bytes; a format this does not know is deflated.
fn is_packed(bytes: &[u8]) -> bool {
    // Pictures (PNG, JPEG, GIF), sound (FLAC, Ogg, MP3 with a tag), Matroska and WebM, web fonts, and
    // ZIP, gzip and Zstandard.
    const STARTS: [&[u8]; 13] = [
        b"\x89PNG\r\n\x1a\n",
        b"\xff\xd8\xff",
        b"GIF87a",
        b"GIF89a",
        b"fLaC",
        b"OggS",
        b"ID3",
        b"\x1aE\xdf\xa3",
        b"wOFF",
        b"wOF2",
        b"PK\x03\x04",
        b"\x1f\x8b\x08",
        b"\x28\xb5\x2f\xfd",
    ];
    // The ISO base media format (MP4, MOV, M4A, HEIF, AVIF) and WebP name themselves after a length.
    let named = |at: usize, name: &[u8]| bytes.get(at..at + name.len()) == Some(name);
    STARTS.iter().any(|start| bytes.starts_with(start))
        || named(4, b"ftyp")
        || (named(0, b"RIFF") && named(8, b"WEBP"))
        || matches!(bytes, [0xff, second, third, ..] if is_mpeg_audio(*second, *third))
}

/// Whether these follow 0xFF at the start of a frame of MPEG audio, Layer II or III, or of AAC (ADTS).
fn is_mpeg_audio(second: u8, third: u8) -> bool {
    let adts = second & 0xf6 == 0xf0 && (third >> 2) & 0xf < 13;
    let version = second & 0x18 != 0x08;
    let layer = matches!(second & 0x06, 0x02 | 0x04);
    let rate = !matches!(third >> 4, 0 | 0xf) && third & 0x0c != 0x0c;
    adts || (second & 0xe0 == 0xe0 && version && layer && rate)
}

/// The permissions every entry has, which are the ZIP writer's own for a file.
const ENTRY_MODE: u32 = 0o644;

/// The assets of `file` that are compressed, at most `most` bytes of them, as an archive of their own;
/// none when there are none.
fn compressed_assets(file: &[u8], most: usize) -> Option<Vec<u8>> {
    /// More than an entry's two headers have beside its name.
    const HEADERS: usize = 256;
    let mut file = zip::ZipArchive::new(Cursor::new(file)).ok()?;
    let mut size = HEADERS;
    let mut entries = Vec::new();
    for index in 0..file.len() {
        let entry = file.by_index_raw(index).ok()?;
        if !entry.name_raw().starts_with(ASSETS.as_bytes()) || entry.compression() != zip::CompressionMethod::Deflated {
            continue;
        }
        let more = usize::try_from(entry.compressed_size()).ok()?.saturating_add(2 * entry.name_raw().len() + HEADERS);
        if size.saturating_add(more) <= most {
            size += more;
            entries.push(index);
        }
    }
    if entries.is_empty() {
        return None;
    }
    let mut kept = zip::ZipWriter::new(Cursor::new(Vec::with_capacity(size)));
    for index in entries {
        kept.raw_copy_file_touch(file.by_index_raw(index).ok()?, zip::DateTime::default(), Some(ENTRY_MODE)).ok()?;
    }
    Some(kept.finish().ok()?.into_inner())
}

/// The entry of `held`, a file this build wrote, that holds the asset `name` with the content
/// `bytes`, to be copied as it is packed. None when `name` is no asset or `held` has other content
/// under it. A name says which content a kit means, not that it was given that content, and a
/// CRC-32 can be the same for two: the packed bytes are unpacked and compared.
fn held_asset<'a, 'b>(held: &'a mut zip::ZipArchive<Cursor<&'b [u8]>>, name: &str, bytes: &[u8]) -> Option<zip::read::ZipFile<'a, Cursor<&'b [u8]>>> {
    name.strip_prefix(ASSETS)?;
    let index = held.index_for_name_raw(name.as_bytes())?;
    let alike = held.by_index_raw(index).is_ok_and(|entry| entry.size() == bytes.len() as u64 && entry.crc32() == crc32fast::hash(bytes));
    if !alike || !held.by_index(index).is_ok_and(|entry| unpacks_to(entry, bytes)) {
        return None;
    }
    held.by_index_raw(index).ok()
}

/// Whether `entry` unpacks to exactly `bytes`.
fn unpacks_to(mut entry: impl Read, bytes: &[u8]) -> bool {
    let mut rest = bytes;
    let mut buffer = vec![0; 1 << 16];
    loop {
        match entry.read(&mut buffer) {
            Ok(0) => return rest.is_empty(),
            Ok(count) => match buffer.get(..count).and_then(|read| rest.strip_prefix(read)) {
                Some(after) => rest = after,
                None => return false,
            },
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
}

/// Whether the archive uses ZIP64: a ZIP64 end of central directory locator, sizes or offsets
/// saturated in the end record, or a ZIP64 field in a central directory entry.
fn uses_zip64(bytes: &[u8]) -> bool {
    let u16_at = |i: usize| bytes.get(i..i + 2).map(|b| u16::from_le_bytes([b.first().copied().unwrap_or(0), b.get(1).copied().unwrap_or(0)]));
    let u32_at = |i: usize| {
        bytes.get(i..i + 4).map(|b| {
            let byte = |n: usize| b.get(n).copied().unwrap_or(0);
            u32::from_le_bytes([byte(0), byte(1), byte(2), byte(3)])
        })
    };
    let lowest = bytes.len().saturating_sub(22 + 65_535);
    let Some(end) = (lowest..=bytes.len().saturating_sub(22)).rev().find(|&i| bytes.get(i..i + 4) == Some(b"PK\x05\x06")) else { return false };
    if end >= 20 && bytes.get(end - 20..end - 16) == Some(b"PK\x06\x07") {
        return true;
    }
    let (count, offset) = (u16_at(end + 10).unwrap_or(0), u32_at(end + 16).unwrap_or(0));
    if count == u16::MAX || offset == u32::MAX || u32_at(end + 12) == Some(u32::MAX) {
        return true;
    }
    let mut at = usize::try_from(offset).unwrap_or(usize::MAX);
    for _ in 0..count {
        // The offset is the file's own word. On a 32-bit target (a kit's engine in the browser) the
        // sum may be past the largest address.
        if bytes.get(at..at.saturating_add(4)) != Some(b"PK\x01\x02") {
            return false;
        }
        let (name, extra, comment) = (u16_at(at + 28).unwrap_or(0), u16_at(at + 30).unwrap_or(0), u16_at(at + 32).unwrap_or(0));
        let start = at + 46 + usize::from(name);
        if has_zip64_field(bytes.get(start..start + usize::from(extra)).unwrap_or_default()) {
            return true;
        }
        at = start + usize::from(extra) + usize::from(comment);
    }
    false
}

/// Whether an entry's extra data holds a ZIP64 field (header id 1).
fn has_zip64_field(extra: &[u8]) -> bool {
    let mut rest = extra;
    while let (Some(id), Some(len)) = (rest.get(0..2), rest.get(2..4)) {
        if id == [1, 0] {
            return true;
        }
        let len = usize::from(u16::from_le_bytes([len.first().copied().unwrap_or(0), len.get(1).copied().unwrap_or(0)]));
        rest = rest.get(4 + len..).unwrap_or_default();
    }
    false
}

/// Whether `name` is a safe entry name: relative, no `..` or `.` component, no backslash, no
/// drive, no NUL.
pub fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains('\\')
        && !name.split('/').any(|part| part == ".." || part == ".")
        && name.as_bytes().get(1).is_none_or(|b| *b != b':')
        && !name.contains('\0')
}

/// [`MAX_ENTRY_BYTES`], which a test lowers to save an entry over it without half a gigabyte.
#[cfg(not(test))]
const fn max_entry_bytes() -> u64 {
    MAX_ENTRY_BYTES
}
#[cfg(test)]
use tests::max_entry_bytes;

/// Whether an entry of `size` bytes, packed into `packed`, is one a reader opens. Content that does
/// not compress is larger packed than it is, and very even content can be packed too well.
fn packed_fits(name: &str, size: u64, packed: u64) -> Result<(), ContainerError> {
    if size > max_entry_bytes() || packed > max_entry_bytes() {
        return Err(damaged(format!("{name} is too large")));
    }
    if name == META && size > packed.saturating_mul(MAX_META_RATIO) {
        return Err(damaged("meta.json is compressed too much"));
    }
    Ok(())
}

/// Whether the file just written keeps the limits a reader has on what was packed, which cannot be
/// told before: one it would refuse is never handed out as saved.
fn opens_again(bytes: &[u8]) -> Result<(), ContainerError> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| damaged(error.to_string()))?;
    for index in 0..zip.len() {
        let entry = zip.by_index_raw(index).map_err(|error| damaged(error.to_string()))?;
        let name = entry.name().map_err(|error| damaged(error.to_string()))?;
        packed_fits(&name, entry.size(), entry.compressed_size())?;
    }
    if uses_zip64(bytes) {
        return Err(damaged("ZIP64 archives are not read"));
    }
    Ok(())
}

/// Whether entries of these names and uncompressed sizes make a file that reads again.
fn fits<'a>(entries: impl Iterator<Item = (&'a str, usize)>) -> Result<(), ContainerError> {
    let mut names = HashSet::new();
    let mut total = 0u64;
    for (name, size) in entries {
        if !names.insert(name) {
            return Err(damaged(format!("{name} appears twice")));
        }
        let size = size as u64;
        if size > max_entry_bytes() {
            return Err(damaged(format!("{name} is too large")));
        }
        total = total.saturating_add(size);
    }
    // From 65,535 entries on the archive is a ZIP64 one, which a reader refuses.
    if names.len() >= usize::from(u16::MAX) {
        return Err(damaged(format!("{} entries (a file with {} or more does not read again)", names.len(), u16::MAX)));
    }
    if total > MAX_TOTAL_BYTES {
        return Err(damaged("the archive is too large"));
    }
    Ok(())
}

fn damaged(message: impl Into<String>) -> ContainerError {
    ContainerError::Damaged(message.into())
}

#[cfg(test)]
mod tests;
