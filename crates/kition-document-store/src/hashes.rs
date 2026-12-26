//! The hash of a file's content, read once for as long as the file stays as it is.
//!
//! One save asks several times what a file holds: the originals, the document's entry, its comments,
//! the check of a failed save. A file of some hundred megabytes was read whole for each. Its hash is
//! kept here with what the system says of the file (its size, its time and, on Unix, its inode and the
//! time of its last change, which no program sets), so it is read again only when one of these moved. A
//! host that writes a file hashes the bytes as they pass and says so ([`remember_hash`]), so what it
//! wrote is not read at all.

use std::collections::VecDeque;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

const READ_CHUNK: usize = 64 * 1024;
/// The files whose hash is kept, the newest ones.
const KEPT: usize = 256;
/// A file changed as late as this can change once more within the same tick of a coarse clock, and
/// would then look the same (FAT counts two seconds): what is read of it is not kept.
const SETTLED: Duration = Duration::from_secs(4);

static KNOWN: Mutex<VecDeque<(State, String)>> = Mutex::new(VecDeque::new());
static READ: AtomicU64 = AtomicU64::new(0);

/// What the system says of a file, which is another when its content is.
#[derive(PartialEq, Eq)]
struct State {
    /// The device and the inode, and the time of the last change to the nanosecond.
    #[cfg(unix)]
    file: (u64, u64, i64, i64),
    #[cfg(not(unix))]
    file: std::path::PathBuf,
    size: u64,
    modified: SystemTime,
}

impl State {
    /// `None` on a system that keeps no time of a file.
    #[cfg_attr(unix, allow(unused_variables))]
    fn of(path: &Path, metadata: &Metadata) -> Option<Self> {
        #[cfg(unix)]
        let file = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino(), metadata.ctime(), metadata.ctime_nsec())
        };
        #[cfg(not(unix))]
        let file = path.to_path_buf();
        Some(Self { file, size: metadata.len(), modified: metadata.modified().ok()? })
    }

    /// Whether the file has been as it is for longer than a clock's tick.
    fn is_settled(&self) -> bool {
        #[cfg(unix)]
        let changed = u64::try_from(self.file.2).map_or(self.modified, |seconds| SystemTime::UNIX_EPOCH + Duration::from_secs(seconds));
        #[cfg(not(unix))]
        let changed = self.modified;
        changed.max(self.modified).elapsed().is_ok_and(|since| since > SETTLED)
    }
}

fn known(state: &State) -> Option<String> {
    let known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    known.iter().rev().find(|(of, _)| of == state).map(|(_, sha256)| sha256.clone())
}

fn keep(state: State, sha256: String) {
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    known.push_back((state, sha256));
    if known.len() > KEPT {
        known.pop_front();
    }
}

/// The SHA-256 (lower-case hex) and the size of the file at `path`, read in chunks unless it is known
/// for the file as it is now.
pub fn file_hash(path: &Path) -> io::Result<(String, u64)> {
    let now = fs::metadata(path)?;
    if let Some(sha256) = State::of(path, &now).as_ref().and_then(known) {
        return Ok((sha256, now.len()));
    }
    let mut file = File::open(path)?;
    let before = State::of(path, &file.metadata()?);
    let (sha256, size) = hash_of(&mut file)?;
    let after = State::of(path, &file.metadata()?);
    // Written while it was read, the hash is of no content the file had.
    if let Some(state) = after.filter(|state| before.as_ref() == Some(state) && state.size == size && state.is_settled()) {
        keep(state, sha256.clone());
    }
    Ok((sha256, size))
}

/// Takes over the hash of the file at `path` from the host that wrote it: `written` is the file's
/// metadata before it was moved there, of the bytes hashed. Another program's file there meanwhile is
/// left to be read.
pub fn remember_hash(path: &Path, written: &Metadata, sha256: &str) {
    let Ok(now) = fs::metadata(path) else { return };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (now.dev(), now.ino()) != (written.dev(), written.ino()) {
            return;
        }
    }
    if now.len() != written.len() || now.modified().ok() != written.modified().ok() {
        return;
    }
    if let Some(state) = State::of(path, &now) {
        keep(state, sha256.to_owned());
    }
}

/// The hash and the size of what is left to read of `file`.
fn hash_of(file: &mut File) -> io::Result<(String, u64)> {
    READ.fetch_add(1, Ordering::Relaxed);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; READ_CHUNK];
    let mut size = 0u64;
    loop {
        let read = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        hasher.update(&buffer[..read]);
        size += read as u64;
    }
    Ok((hex::encode(hasher.finalize()), size))
}

/// How many times this process read a file whole for its hash, for tests: a run on a large file is to
/// read it as seldom as it can.
#[doc(hidden)]
pub fn files_hashed() -> u64 {
    READ.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sha256(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    #[test]
    fn what_a_host_wrote_is_not_read_and_any_other_change_is() {
        let dir = tempfile::tempdir().unwrap();
        let (staged, file) = (dir.path().join(".staged"), dir.path().join("a.memo"));
        let write = |bytes: &[u8]| {
            fs::write(&staged, bytes).unwrap();
            let written = fs::metadata(&staged).unwrap();
            fs::rename(&staged, &file).unwrap();
            written
        };
        // A hash no reading would give shows where the answer is from.
        remember_hash(&file, &write(b"first"), "told");
        assert_eq!(file_hash(&file).unwrap(), ("told".to_owned(), 5));
        // Other bytes, as many of them, and the time the file had: only the system's mark moves.
        #[cfg(unix)]
        {
            let before = fs::metadata(&file).unwrap().modified().unwrap();
            // Past the tick of the clock the file was moved in.
            std::thread::sleep(Duration::from_millis(50));
            fs::write(&file, b"other").unwrap();
            fs::OpenOptions::new().write(true).open(&file).unwrap().set_modified(before).unwrap();
            assert_eq!(file_hash(&file).unwrap(), (sha256(b"other"), 5));
        }
        fs::write(&file, b"longer than that").unwrap();
        assert_eq!(file_hash(&file).unwrap(), (sha256(b"longer than that"), 16));
        // Another program's file, there since the host's was: not what the host hashed.
        let written = write(b"mine");
        fs::write(&file, b"theirs").unwrap();
        remember_hash(&file, &written, "told");
        assert_eq!(file_hash(&file).unwrap(), (sha256(b"theirs"), 6));
        assert!(file_hash(&dir.path().join("none")).is_err());

        for index in 0..KEPT + 8 {
            let file = dir.path().join(index.to_string());
            fs::write(&file, b"x").unwrap();
            remember_hash(&file, &fs::metadata(&file).unwrap(), "told");
        }
        assert_eq!(KNOWN.lock().unwrap().len(), KEPT);
    }
}
