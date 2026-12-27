//! Fixture locations and race-free generation.
//!
//! Fixtures live in `<workspace>/target/fixtures/<crate>/` whatever `CARGO_TARGET_DIR` is, so
//! parallel agents with private target dirs share one generated set. `KITION_MEDIA_FIXTURES_DIR`
//! overrides the root. Media is never committed.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::oracle;

/// The workspace root, three levels above `crates/media/testkit`.
pub fn workspace_root() -> PathBuf {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = here.ancestors().nth(3).unwrap_or(here);
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

/// Root of all generated fixtures: `$KITION_MEDIA_FIXTURES_DIR` or `<workspace>/target/fixtures`.
pub fn fixtures_root() -> PathBuf {
    match std::env::var_os("KITION_MEDIA_FIXTURES_DIR").filter(|v| !v.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => workspace_root().join("target").join("fixtures"),
    }
}

/// `<fixtures root>/<sub>` (created). `sub` may contain `/` (e.g. `"opus/oracle"`).
pub fn fixtures_dir(sub: &str) -> PathBuf {
    let mut d = fixtures_root();
    for part in sub.split('/').filter(|p| !p.is_empty()) {
        d.push(part);
    }
    std::fs::create_dir_all(&d).unwrap_or_else(|e| panic!("create {}: {e}", d.display()));
    d
}

/// A temporary sibling of `out` that no other thread or process will pick: the stem gets
/// `.tmp-<pid>-<thread>-<n>` and the extension is kept (ffmpeg chooses the muxer from it).
pub fn temp_path(out: &Path) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let tid = format!("{:?}", std::thread::current().id()).replace(|c: char| !c.is_ascii_alphanumeric(), "");
    let n = N.fetch_add(1, Ordering::Relaxed);
    let stem = out.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let name = match out.extension() {
        Some(ext) => format!("{stem}.tmp-{}-{tid}-{n}.{}", std::process::id(), ext.to_string_lossy()),
        None => format!("{stem}.tmp-{}-{tid}-{n}", std::process::id()),
    };
    out.with_file_name(name)
}

/// Whether there is a file with something in it at `path`.
fn holds_something(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// Return `out` if it already exists (non-empty); otherwise run `make(tmp)` on a [`temp_path`]
/// and atomically rename the result into place. Concurrent generators race harmlessly.
/// `None` when there is no such file in the end, after reporting a skip ([`oracle::skip`], so a failure where
/// the oracles are required): `make` failed, or left no file or an empty one, or the file cannot be put in
/// place. The temporary file is removed.
pub fn generate(out: &Path, make: impl FnOnce(&Path) -> bool) -> Option<PathBuf> {
    if holds_something(out) {
        return Some(out.to_path_buf());
    }
    if let Some(dir) = out.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = temp_path(out);
    let failed = if !make(&tmp) {
        Some("the fixture was not made".to_owned())
    } else if !holds_something(&tmp) {
        Some("its generator succeeded and left no fixture, or an empty one".to_owned())
    } else {
        // Where a file in use is not replaced, another generator's is as good.
        let error = std::fs::rename(&tmp, out).err().filter(|_| !holds_something(out));
        error.map(|error| format!("the fixture cannot be put in place: {error}"))
    };
    let _ = std::fs::remove_file(&tmp);
    let Some(failed) = failed else { return Some(out.to_path_buf()) };
    oracle::skip(&out.file_name().unwrap_or(out.as_os_str()).to_string_lossy(), &failed);
    None
}

/// Status of one fixture for the fixture generator.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Made,
    Cached,
    Skipped,
}

/// Print a `FIXTURE <made|cached|skipped> <name>` line.
pub fn report(name: &str, status: Status) {
    let s = match status {
        Status::Made => "made",
        Status::Cached => "cached",
        Status::Skipped => "skipped",
    };
    println!("FIXTURE {s} {name}");
}

/// Run a fixture generator and [`report`] it: `cached` when every path in `outputs` existed
/// before, `made` when `generate` succeeded, `skipped` otherwise.
pub fn generate_and_report<T>(name: &str, outputs: &[PathBuf], generate: impl FnOnce() -> Option<T>) -> Option<T> {
    let existed = !outputs.is_empty() && outputs.iter().all(|p| std::fs::metadata(p).is_ok_and(|m| m.len() > 0));
    let r = generate();
    report(
        name,
        match (&r, existed) {
            (None, _) => Status::Skipped,
            (Some(_), true) => Status::Cached,
            (Some(_), false) => Status::Made,
        },
    );
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_is_the_workspace() {
        assert!(workspace_root().join("Cargo.toml").exists());
        assert!(workspace_root().join("crates").join("media").join("testkit").exists());
    }

    #[test]
    fn temp_paths_are_unique_and_keep_the_extension() {
        let out = Path::new("/x/clip.mp4");
        let a = temp_path(out);
        let b = temp_path(out);
        assert_ne!(a, b);
        assert_eq!(a.extension().unwrap(), "mp4");
        let other = std::thread::spawn(move || temp_path(Path::new("/x/clip.mp4"))).join().unwrap();
        assert_ne!(a, other);
    }

    #[test]
    fn generate_is_cached_and_atomic() {
        let dir = std::env::temp_dir().join(format!("kition-media-testkit-gen-{}", std::process::id()));
        let out = dir.join("f.bin");
        let _ = std::fs::remove_file(&out);
        assert!(generate(&out, |_| false).is_none());
        assert!(!out.exists());
        let p = generate(&out, |t| std::fs::write(t, b"abc").is_ok()).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"abc");
        // cached: the generator is not called again
        let p2 = generate(&out, |_| panic!("regenerated")).unwrap();
        assert_eq!(p, p2);
    }

    /// Runs itself once per way a fixture can be missing, with the oracles required and without: what is
    /// required is an environment variable of the process.
    #[test]
    fn a_fixture_that_is_not_there_is_a_failure_where_oracles_are_required() {
        const WAY: &str = "KITION_MEDIA_TESTKIT_MISSING";
        const TEST: &str = "fixtures::tests::a_fixture_that_is_not_there_is_a_failure_where_oracles_are_required";
        if let Ok(way) = std::env::var(WAY) {
            let dir = std::env::temp_dir().join(format!("kition-media-testkit-missing-{}", std::process::id()));
            let out = dir.join("clip.webm");
            if way == "unplaceable" {
                std::fs::create_dir_all(out.join("in the way")).unwrap();
            }
            let made = std::panic::catch_unwind(|| {
                generate(&out, |tmp| match way.as_str() {
                    "failed" => false,
                    "missing" => true,
                    "empty" => std::fs::write(tmp, b"").is_ok(),
                    _ => std::fs::write(tmp, b"abc").is_ok(),
                })
            });
            let left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().file_name()).filter(|name| name != "clip.webm").collect();
            let _ = std::fs::remove_dir_all(&dir);
            assert!(left.is_empty(), "{left:?} is left");
            assert_eq!(made.unwrap_or_else(|panic| std::panic::resume_unwind(panic)), None);
            return;
        }
        let run = |way: &str, required: &str| {
            let run = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", TEST, "--nocapture"])
                .envs([(WAY, way), (oracle::REQUIRE_ENV, required)])
                .output()
                .unwrap();
            (run.status.success(), String::from_utf8_lossy(&run.stderr).into_owned())
        };
        for (way, said) in [("failed", "was not made"), ("missing", "left no fixture"), ("empty", "or an empty one"), ("unplaceable", "put in place")]
        {
            let (passed, stderr) = run(way, "1");
            assert!(!passed && stderr.contains("clip.webm") && stderr.contains(said) && stderr.contains("forbids skipping"), "{way}: {stderr}");
            let (passed, stderr) = run(way, "0");
            assert!(passed && stderr.contains("SKIPPED (clip.webm)") && stderr.contains(said), "{way}: {stderr}");
        }
    }
}
