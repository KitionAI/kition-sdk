//! What a workspace file holds, by the hash of the bytes a kit read of it or a commit wrote.
//!
//! A file's version is its modification time and size ([`version_of`]). A program can change the file
//! and keep both: one that puts an older copy back with its old time, or one that saves twice within
//! one tick of a coarse clock. The system's own mark of the file (on Unix the time of its last change,
//! which no program sets) moves then, and also when nothing of the content did (permissions, an
//! extended attribute, a link). So where only that mark moved, the content decides. It is hashed once,
//! from the bytes as they pass, so nothing is read for it.

use std::fs::{File, Metadata};
use std::io::Read;
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::files::version_of;

/// The hash and the size of a file's content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Content {
    /// SHA-256, lower-case hex.
    pub sha256: String,
    pub size: u64,
}

impl Content {
    pub fn of(bytes: &[u8]) -> Self {
        let mut read = Passed::default();
        read.take(bytes);
        read.content()
    }

    /// The content of the file at `path`, read in chunks.
    pub fn read(path: &Path) -> std::io::Result<Self> {
        let mut file = File::open(path)?;
        let mut read = Passed::default();
        let mut buffer = vec![0; 1 << 20];
        loop {
            match file.read(&mut buffer) {
                Ok(0) => return Ok(read.content()),
                Ok(count) => read.take(&buffer[..count]),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(error) => return Err(error),
            }
        }
    }
}

/// The bytes of a file that passed so far, from its start.
#[derive(Clone, Default)]
pub(crate) struct Passed {
    hash: Sha256,
    size: u64,
}

impl Passed {
    pub(crate) fn take(&mut self, bytes: &[u8]) {
        self.hash.update(bytes);
        self.size += bytes.len() as u64;
    }

    pub(crate) fn content(&self) -> Content {
        Content { sha256: hex::encode(self.hash.clone().finalize()), size: self.size }
    }
}

/// When the system last marked the file as changed, which no program sets. Another system than Unix has
/// none in std, so a change that keeps the time and the size is not seen there.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Mark(Option<(i64, i64)>);

impl Mark {
    #[cfg(unix)]
    fn of(metadata: &Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self(Some((metadata.ctime(), metadata.ctime_nsec())))
    }

    #[cfg(not(unix))]
    fn of(_: &Metadata) -> Self {
        Self(None)
    }

    /// Of the file at `at`, which was `written` before it was moved there: the move marks it.
    #[cfg(unix)]
    fn moved(at: &Path, written: &Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        let same = |now: &Metadata| now.ino() == written.ino() && version_of(now) == version_of(written);
        std::fs::metadata(at).ok().filter(same).map_or_else(|| Self::of(written), |now| Self::of(&now))
    }

    #[cfg(not(unix))]
    fn moved(_: &Path, written: &Metadata) -> Self {
        Self::of(written)
    }
}

/// The file as the kit knows it.
pub(crate) struct Known {
    /// Its time and size then ([`version_of`]).
    stamp: String,
    mark: Mark,
    /// The version the kit was given.
    version: String,
    passed: Passed,
}

impl Known {
    /// A file the kit starts to read at `version`.
    pub(crate) fn reading(metadata: &Metadata, version: String) -> Self {
        Self { stamp: version_of(metadata), mark: Mark::of(metadata), version, passed: Passed::default() }
    }

    /// The file a commit moved to `at`, `written` before the move, of the bytes that `passed`.
    pub(crate) fn wrote(at: &Path, written: &Metadata, passed: Passed) -> Self {
        let stamp = version_of(written);
        Self { version: stamp.clone(), stamp, mark: Mark::moved(at, written), passed }
    }

    pub(crate) fn version(&self) -> &str {
        &self.version
    }

    /// Takes the bytes the kit read at `offset`, when all before them passed.
    pub(crate) fn pass(&mut self, offset: u64, bytes: &[u8]) {
        if offset == self.passed.size {
            self.passed.take(bytes);
        }
    }

    /// Whether all of the file's `size` bytes passed.
    pub(crate) fn is_whole(&self, size: u64) -> bool {
        self.passed.size == size
    }

    /// What the file holds, once all of its `size` bytes passed.
    pub(crate) fn content(&self, size: u64) -> Option<Content> {
        self.is_whole(size).then(|| self.passed.content())
    }

    /// The version of the file at `path` now, whose metadata is `metadata`: the known one while its
    /// content is.
    pub(crate) fn version_now(&mut self, path: &Path, metadata: &Metadata) -> String {
        let stamp = version_of(metadata);
        if stamp != self.stamp {
            return stamp;
        }
        let mark = Mark::of(metadata);
        if mark == self.mark {
            return self.version.clone();
        }
        match Content::read(path) {
            Ok(now) if self.content(metadata.len()).is_some_and(|known| known == now) => {
                self.mark = mark;
                self.version.clone()
            }
            Ok(now) => format!("\"{}-{}\"", stamp.trim_matches('"'), &now.sha256[..16]),
            // Its next reader is told that it does not read.
            Err(_) => format!("\"{}-changed\"", stamp.trim_matches('"')),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::files::{FileError, FilesManifest, GrantStore, Right, SessionRequest, WriteChunk};

    const PERSON: &str = "person:local";

    /// regressions/issue-same-size-and-time: another program puts content of the same size in the file and
    /// sets its old time again, as a tool that restores a copy does. The kit reads it again, and does
    /// not save over it.
    #[test]
    fn a_change_that_keeps_the_size_and_the_time_is_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let file = root.join("a.grid");
        std::fs::write(&file, b"before").unwrap();
        let store = GrantStore::new(Some(root.clone()));
        let request = SessionRequest { kit: "kit.grid", principal: PERSON, document: None, manifest: FilesManifest::default(), read_only: false };
        let session = store.open_session(request).unwrap();
        let handle = store.grant_document(&session, PERSON, "a.grid", &[Right::Read, Right::Write], false).unwrap().handle;
        let version = || store.stat(&session, PERSON, &handle).unwrap().version.unwrap();
        let content = || store.document_now(&session, PERSON, "a.grid").unwrap().1;
        let read = || {
            // In two parts, as a kit reads a large file.
            let first = store.read(&session, PERSON, &handle, 0, Some(4)).unwrap();
            let rest = store.read(&session, PERSON, &handle, 4, None).unwrap();
            assert_eq!(first.version, rest.version);
            ([first.bytes, rest.bytes].concat(), rest.version)
        };
        let save = |bytes: &[u8], expected: &str| {
            store.write(&session, PERSON, &handle, WriteChunk { bytes, offset: 0, last: true, expected: Some(expected) }, false)
        };
        let change_unseen = |bytes: &[u8]| {
            let time = std::fs::metadata(&file).unwrap().modified().unwrap();
            // Past the tick of the file system's clock.
            std::thread::sleep(std::time::Duration::from_millis(20));
            std::fs::write(&file, bytes).unwrap();
            File::options().write(true).open(&file).unwrap().set_modified(time).unwrap();
        };

        let (bytes, first) = read();
        assert_eq!((bytes.as_slice(), &first), (b"before".as_slice(), &version()));
        assert_eq!(content(), Some(Content::of(b"before")));
        change_unseen(b"theirs");
        assert!(matches!(save(b"mine", &first), Err(FileError::Conflict(_))));
        assert_ne!(version(), first);
        assert_eq!(content(), None, "what the kit read is not what the file holds");
        let (bytes, second) = read();
        assert_eq!((bytes.as_slice(), &second), (b"theirs".as_slice(), &version()));

        // The same after a save of the kit's own.
        let saved = save(b"mine!!", &second).unwrap().unwrap();
        assert_eq!((version(), content()), (saved.clone(), Some(Content::of(b"mine!!"))));
        change_unseen(b"others");
        assert!(matches!(save(b"again!", &saved), Err(FileError::Conflict(_))));
        assert_eq!(std::fs::read(&file).unwrap(), b"others");
    }

    /// Permissions, an extended attribute or a link change the file's mark, not its content: no version
    /// changes, and a save goes on.
    #[test]
    fn a_file_whose_content_stayed_keeps_its_version() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let file = root.join("a.grid");
        std::fs::write(&file, b"before").unwrap();
        let store = GrantStore::new(Some(root));
        let request = SessionRequest { kit: "kit.grid", principal: PERSON, document: None, manifest: FilesManifest::default(), read_only: false };
        let session = store.open_session(request).unwrap();
        let handle = store.grant_document(&session, PERSON, "a.grid", &[Right::Read, Right::Write], false).unwrap().handle;
        let version = store.read(&session, PERSON, &handle, 0, None).unwrap().version;
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(store.stat(&session, PERSON, &handle).unwrap().version.as_deref(), Some(version.as_str()));
        let chunk = WriteChunk { bytes: b"mine", offset: 0, last: true, expected: Some(&version) };
        store.write(&session, PERSON, &handle, chunk, false).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"mine");
    }
}
