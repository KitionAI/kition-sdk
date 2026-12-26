//! The last whole read of each document ([`super::guard::objects_from`]), kept for the state it is
//! of ([`State`]): the history, the guard and a change found in the file each compare the same state,
//! and a document of thousands of objects takes a second to read. A document read again from its file,
//! opened again or closed is forgotten here ([`KitManager::replaced`]): its version alone does not
//! tell it from the one before, as a file may keep its KDM state with its version.
//!
//! What a kit derives from files outside the document moves without the version: a change of those
//! ([`super::inputs`]) drops the read.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Map, Value};

use crate::document_data::Incarnation;
use crate::manager::KitManager;

/// How many documents' reads are kept.
const DOCUMENTS: usize = 4;
/// How many objects the kept reads hold together; the newest read is kept whatever it holds.
const OBJECTS: usize = 100_000;

/// The state a read is of: the document as one kit process holds it, and its object model's version.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct State {
    incarnation: Incarnation,
    version: String,
}

impl State {
    pub(crate) async fn of(kits: &KitManager, kit_id: &str, document_id: &str) -> Option<Self> {
        let version = super::model_version(kits, kit_id, document_id).await?;
        Some(Self { incarnation: kits.current_incarnation(document_id).await?, version })
    }
}

struct Held {
    document: String,
    state: State,
    objects: Arc<Map<String, Value>>,
}

#[derive(Default)]
pub(crate) struct Reads(Mutex<VecDeque<Held>>);

impl Reads {
    /// The objects of `document` in `state`, when that is what was read last of it.
    pub(crate) fn at(&self, document: &str, state: &State) -> Option<Map<String, Value>> {
        let held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let objects = held.iter().find(|held| held.document == document && held.state == *state).map(|held| Arc::clone(&held.objects))?;
        drop(held);
        Some(Map::clone(&objects))
    }

    pub(crate) fn keep(&self, document: &str, state: State, objects: &Map<String, Value>) {
        let new = Held { document: document.to_owned(), state, objects: Arc::new(objects.clone()) };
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

    fn state(process: &str, version: &str) -> State {
        State { incarnation: Incarnation { namespace: process.to_owned(), wire: "1".to_owned() }, version: version.to_owned() }
    }

    #[test]
    fn a_read_is_answered_for_its_state_alone_and_the_oldest_go_first() {
        let reads = Reads::default();
        let (one, two) = (state("p", "1"), state("p", "2"));
        reads.keep("a", one.clone(), &objects(2));
        assert_eq!(reads.at("a", &one), Some(objects(2)));
        assert_eq!(reads.at("a", &two), None);
        assert_eq!(reads.at("a", &state("q", "1")), None, "the same version in another process is another document");
        assert_eq!(reads.at("b", &one), None, "another document's version is not this one's");
        reads.keep("a", two.clone(), &objects(3));
        assert_eq!(reads.at("a", &one), None, "one read a document");
        for document in ["b", "c", "d", "e"] {
            reads.keep(document, one.clone(), &objects(1));
        }
        assert_eq!(reads.at("a", &two), None);
        assert!(reads.at("b", &one).is_some());
        reads.keep("large", one.clone(), &objects(OBJECTS + 1));
        assert!(reads.at("large", &one).is_some(), "the newest is kept whatever it holds");
        assert_eq!(reads.at("e", &one), None);
        reads.forget("large");
        assert_eq!(reads.at("large", &one), None);
    }
}
