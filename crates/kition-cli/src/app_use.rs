//! When an app last used the `kition` it was registered with: `apps/<app>.seen` in the Kition home,
//! which Kition Desktop shows a person beside the app, so they can tell that the registration works.
//! `kition mcp --app <app>` writes it when the app first calls a tool, and once an hour after that:
//! starting the server and listing its tools is not use, for apps do that by themselves.
//!
//! ```json
//! { "format": 1, "app": "cursor", "seen": 1798300800000, "version": "0.2.2026122601" }
//! ```
//!
//! `seen` is in Unix milliseconds and `version` is `kition`'s. The file stays on this machine.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::home::Home;

/// How long a note stands before it is written again.
const EVERY: Duration = Duration::from_secs(3600);

/// The use one app makes of this `kition`.
#[derive(Debug)]
pub struct AppUse {
    folder: PathBuf,
    app: String,
    noted: Mutex<Option<Instant>>,
}

impl AppUse {
    /// The use `app` makes, noted in `home`.
    pub fn new(home: &Home, app: &str) -> Self {
        Self { folder: home.apps(), app: app.to_owned(), noted: Mutex::new(None) }
    }

    /// The app calls a tool now. A note that cannot be written costs the call nothing.
    pub fn note(&self) {
        self.note_every(EVERY);
    }

    fn note_every(&self, every: Duration) {
        let mut noted = self.noted.lock().unwrap_or_else(PoisonError::into_inner);
        if noted.is_none_or(|at| at.elapsed() >= every) && self.write().is_ok() {
            *noted = Some(Instant::now());
        }
    }

    fn write(&self) -> std::io::Result<()> {
        let seen = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        let note = json!({ "format": 1, "app": self.app, "seen": seen, "version": crate::VERSION });
        std::fs::create_dir_all(&self.folder)?;
        let scratch = crate::fetch::scratch(&self.folder, ".seen");
        let written =
            std::fs::write(&scratch, note.to_string()).and_then(|()| std::fs::rename(&scratch, self.folder.join(format!("{}.seen", self.app))));
        if written.is_err() {
            let _ = std::fs::remove_file(&scratch);
        }
        written
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_note_stands_for_an_hour() {
        let dir = tempfile::tempdir().unwrap();
        let used = AppUse::new(&Home::at(dir.path()), "studio");
        let file = dir.path().join("apps").join("studio.seen");
        used.note();
        std::fs::remove_file(&file).unwrap();
        used.note();
        assert!(!file.exists(), "written again within the hour");
        used.note_every(Duration::ZERO);
        assert!(file.is_file());
        assert_eq!(std::fs::read_dir(dir.path().join("apps")).unwrap().count(), 1);
    }

    #[test]
    fn a_note_that_could_not_be_written_is_tried_again() {
        let dir = tempfile::tempdir().unwrap();
        let used = AppUse::new(&Home::at(dir.path()), "studio");
        std::fs::write(dir.path().join("apps"), "not a folder").unwrap();
        used.note();
        std::fs::remove_file(dir.path().join("apps")).unwrap();
        used.note();
        assert!(dir.path().join("apps").join("studio.seen").is_file());
    }
}
