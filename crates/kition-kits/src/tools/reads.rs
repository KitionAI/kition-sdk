//! The last whole read of each document ([`super::guard::objects_from`]), kept for the version it is
//! of: the history, the guard and a change found in the file each compare the same version, and a
//! document of thousands of objects takes a second to read. A version names one state of one opened
//! document (`kition_kdm::Version`), so a document read again from its file is never answered from
//! here.
//!
//! What a kit derives from files outside the document moves without the version: a change of those
//! ([`super::inputs`]) drops the read.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Map, Value};

/// How many documents' reads are kept.
const DOCUMENTS: usize = 4;
/// How many objects the kept reads hold together; the newest read is kept whatever it holds.
const OBJECTS: usize = 100_000;

struct Held {
    document: String,
    version: String,
    objects: Arc<Map<String, Value>>,
}

#[derive(Default)]
pub(crate) struct Reads(Mutex<VecDeque<Held>>);

impl Reads {
    /// The objects of `document` at `version`, when that is what was read last of it.
    pub(crate) fn at(&self, document: &str, version: &str) -> Option<Map<String, Value>> {
        let held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let objects = held.iter().find(|held| held.document == document && held.version == version).map(|held| Arc::clone(&held.objects))?;
        drop(held);
        Some(Map::clone(&objects))
    }

    pub(crate) fn keep(&self, document: &str, version: String, objects: &Map<String, Value>) {
        let new = Held { document: document.to_owned(), version, objects: Arc::new(objects.clone()) };
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        held.retain(|held| held.document != document);
        held.push_back(new);
        while held.len() > 1 && (held.len() > DOCUMENTS || held.iter().map(|held| held.objects.len()).sum::<usize>() > OBJECTS) {
            held.pop_front();
        }
    }

    pub(crate) fn forget(&self, document: &str) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).retain(|held| held.document != document);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn objects(count: usize) -> Map<String, Value> {
        (0..count).map(|at| (at.to_string(), json!({ "$type": "T" }))).collect()
    }

    #[test]
    fn a_read_is_answered_for_its_version_alone_and_the_oldest_go_first() {
        let reads = Reads::default();
        reads.keep("a", "1".into(), &objects(2));
        assert_eq!(reads.at("a", "1"), Some(objects(2)));
        assert_eq!(reads.at("a", "2"), None);
        assert_eq!(reads.at("b", "1"), None, "another document's version is not this one's");
        reads.keep("a", "2".into(), &objects(3));
        assert_eq!(reads.at("a", "1"), None, "one read a document");
        for document in ["b", "c", "d", "e"] {
            reads.keep(document, "1".into(), &objects(1));
        }
        assert_eq!(reads.at("a", "2"), None);
        assert!(reads.at("b", "1").is_some());
        reads.keep("large", "1".into(), &objects(OBJECTS + 1));
        assert!(reads.at("large", "1").is_some(), "the newest is kept whatever it holds");
        assert_eq!(reads.at("e", "1"), None);
        reads.forget("large");
        assert_eq!(reads.at("large", "1"), None);
    }
}
