//! The folder a machine keeps the kits' files in, each once: `<sha256>.<extension>`. Whoever reads
//! one can tell from its name whether the bytes are right, so the folder may be copied, served or
//! shared as it is.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::LockedFile;

/// A folder of files named by their content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Folder(PathBuf);

/// The SHA-256 of `bytes`, in lower-case hexadecimal.
#[must_use]
pub fn sha256_of(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

impl Folder {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self(root.into())
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.0
    }

    /// Where `file` is, or would be.
    #[must_use]
    pub fn path(&self, file: &LockedFile) -> PathBuf {
        self.0.join(file.name())
    }

    /// Whether `file` is here, by its name and length: files are placed whole, with one rename.
    #[must_use]
    pub fn has(&self, file: &LockedFile) -> bool {
        std::fs::metadata(self.path(file)).is_ok_and(|found| found.is_file() && found.len() == file.size)
    }

    /// The bytes of `file`, when they are here and are the ones the lock names.
    #[must_use]
    pub fn read(&self, file: &LockedFile) -> Option<Vec<u8>> {
        let bytes = std::fs::read(self.path(file)).ok()?;
        (sha256_of(&bytes) == file.sha256).then_some(bytes)
    }

    /// Moves the file at `from`, on the same disk, here as `file` once its bytes are the lock's.
    pub(crate) fn place(&self, from: &Path, file: &LockedFile) -> Result<(), String> {
        let bytes = std::fs::read(from).map_err(|error| format!("{}: {error}", file.path))?;
        let found = sha256_of(&bytes);
        if found != file.sha256 {
            return Err(format!("{}: has the SHA-256 {found}, and the kit's lock gives {}: refused", file.path, file.sha256));
        }
        std::fs::create_dir_all(&self.0).map_err(|error| format!("cannot write {}: {error}", self.0.display()))?;
        std::fs::rename(from, self.path(file)).map_err(|error| format!("cannot write {}: {error}", self.path(file).display()))
    }
}
