//! A download's progress on stderr, on one line written over as it goes: only when stderr is a
//! terminal, so scripts and `kition mcp`'s output see nothing of it. With `--progress json` (a
//! host that shows the download itself), one JSON line per update instead, terminal or not:
//! `{"kition":"progress","name":"note","done":4200000,"total":11000000}`, the last one with
//! `done` equal to `total`.

use std::io::{IsTerminal, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Whether progress is written as JSON lines (`--progress json`).
static JSON: AtomicBool = AtomicBool::new(false);

/// Writes every download's progress as JSON lines on stderr from now on.
pub fn report_json() {
    JSON.store(true, Ordering::Relaxed);
}

/// How often the line is written again at most.
const EVERY: Duration = Duration::from_millis(100);

pub struct Progress {
    name: String,
    on: bool,
    json: bool,
    shown: bool,
    last: Option<Instant>,
}

impl Progress {
    /// The progress of downloading `name`, shown when stderr is a terminal.
    pub fn new(name: &str) -> Self {
        let json = JSON.load(Ordering::Relaxed);
        Self { name: name.to_owned(), on: json || std::io::stderr().is_terminal(), json, shown: false, last: None }
    }

    /// `done` bytes of `total` downloaded.
    pub fn update(&mut self, done: u64, total: u64) {
        if !self.on || (done < total && self.last.is_some_and(|last| last.elapsed() < EVERY)) {
            return;
        }
        self.last = Some(Instant::now());
        let mut stderr = std::io::stderr().lock();
        if self.json {
            let _ = writeln!(stderr, "{}", json_line(&self.name, done, total));
            let _ = stderr.flush();
            return;
        }
        self.shown = true;
        let _ = write!(stderr, "\r\x1b[2K{}", line(&self.name, done, total));
        let _ = stderr.flush();
    }

    /// Clears the line, so what follows starts on a clean one.
    pub fn finish(&mut self) {
        if self.shown {
            let mut stderr = std::io::stderr().lock();
            let _ = write!(stderr, "\r\x1b[2K");
            let _ = stderr.flush();
            self.shown = false;
        }
    }
}

impl Drop for Progress {
    fn drop(&mut self) {
        self.finish();
    }
}

/// The progress line: `note  4.2 MB / 11.0 MB  38%`.
pub fn line(name: &str, done: u64, total: u64) -> String {
    let percent = (done.saturating_mul(100)).checked_div(total).unwrap_or(100).min(100);
    format!("{name}  {} / {}  {percent}%", super::bytes(done), super::bytes(total))
}

/// A progress update as `--progress json` writes it.
pub fn json_line(name: &str, done: u64, total: u64) -> String {
    serde_json::json!({ "kition": "progress", "name": name, "done": done, "total": total }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_the_kit_the_bytes_and_the_percent() {
        assert_eq!(line("note", 4_200_000, 11_000_000), "note  4.2 MB / 11.0 MB  38%");
        assert_eq!(line("note", 0, 0), "note  0 B / 0 B  100%");
    }

    #[test]
    fn a_json_line_names_the_download_and_its_bytes() {
        let line: serde_json::Value = serde_json::from_str(&json_line("table editor", 5, 10)).unwrap();
        assert_eq!(line, serde_json::json!({ "kition": "progress", "name": "table editor", "done": 5, "total": 10 }));
    }
}
