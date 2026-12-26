//! [`check_comments`] on a kit with the shared comment commands, and on kits that go wrong each in
//! one way: the contract names the way.
#![allow(clippy::unwrap_used, clippy::indexing_slicing)]

use std::sync::Arc;

use super::*;
use crate::comments::{self, Anchors, Caller};
use crate::kdm::comment::{COMMENT_THREAD_TYPE_DESCRIBED_JSON, COMMENT_TYPE_JSON, CommentAnchor};
use crate::kdm::{ActorId, DocId, KdmError, KdmState, ObjectId, Origin, Schema, Tx, UndoScope};
use crate::session::KitError;

/// One way a kit answers the comment commands wrongly.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fault {
    None,
    /// The writes that answer nothing answer `null`.
    AnswersNull,
    /// `comment.list` answers the threads without `threads` around them.
    BareList,
    /// `comment.list` takes no filter by author.
    IgnoresTheAuthor,
    /// `comment.add` without `anchor` goes to the selection.
    TakesTheSelection,
    /// A reply's thread is taken in `thread` too.
    TakesAnotherForm,
    /// An agent names whom a comment is by.
    TakesAName,
    /// Deleting the first comment deletes the thread.
    FirstTakesTheThread,
    /// Whoever may edit the document changes everyone's words.
    AnyoneEdits,
    /// Whoever may comment may do what one who edits may.
    IgnoresTheRole,
    /// The file keeps no comments.
    Forgets,
    /// An undo leaves the comments.
    KeepsOnUndo,
    /// A thread goes with what it is on.
    DropsWithItsPlace,
    /// A thread without a place looks like any other.
    HidesThatItsPlaceIsGone,
}

/// Anchors on the items of a list, by id.
struct Items;

impl Anchors for Items {
    fn schema(&self) -> Value {
        json!({ "type": "object", "x-khp-type": "kdm.CommentAnchor", "properties": { "ids": { "type": "array", "items": { "type": "string" }, "required": true } } })
    }

    fn notation(&self) -> String {
        "{ ids: [item id] }".to_owned()
    }

    fn check(&self, tx: &Tx<'_>, value: &Value) -> crate::session::Result<CommentAnchor> {
        let ids: Vec<String> = value["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        if ids.is_empty() || !ids.iter().all(|id| tx.exists(&ObjectId::from_string(id.clone()))) {
            return Err(KitError::new(format!("invalid-params: `anchor` is {}", self.notation())));
        }
        Ok(CommentAnchor { ids, ..CommentAnchor::default() })
    }
}

struct List {
    doc: KdmState,
    role: Role,
    selected: Option<Value>,
    fault: Fault,
}

fn schema() -> Arc<Schema> {
    let text = format!(
        r#"{{ "kdm": 1, "kit": "kit.test", "schemaVersion": 1, "root": "List", "types": {{ "List": {{ "fields": {{ "title": {{ "kind": "string" }} }} }}, "Item": {{ "fields": {{ "title": {{ "kind": "string" }} }} }}, "CommentThread": {COMMENT_THREAD_TYPE_DESCRIBED_JSON}, "Comment": {COMMENT_TYPE_JSON} }} }}"#
    );
    Arc::new(Schema::parse(&text).unwrap())
}

impl List {
    fn new(fault: Fault) -> Self {
        let (doc, ()) = KdmState::create_with(schema(), DocId::new(), ActorId::random(), &Origin::system("open"), |tx| {
            tx.create("List", Map::new())?;
            for item in ["milk", "bread"] {
                tx.create_with_id("Item", &ObjectId::from_string(item), Map::new())?;
            }
            Ok(())
        })
        .unwrap();
        Self { doc, role: Role::Edit, selected: None, fault }
    }

    /// Runs `write` as one transaction of `origin` and answers its own refusal as it is.
    fn transact(&mut self, origin: &Origin, write: impl FnOnce(&mut Tx<'_>) -> crate::session::Result<Value>) -> Result<Value, String> {
        let mut refused = None;
        let ran = self.doc.transact(origin, |tx| {
            write(tx).map_err(|error| {
                refused = Some(error.to_string());
                KdmError::InvalidValue { ty: String::new(), field: String::new(), reason: String::new() }
            })
        });
        ran.map_err(|error| refused.unwrap_or_else(|| error.to_string()))
    }

    fn listed(&self, mut params: Value) -> Result<Value, String> {
        if self.fault == Fault::IgnoresTheAuthor {
            params.as_object_mut().unwrap().remove("author");
        }
        let mut listed = comments::list(&self.doc, &params).map_err(|error| error.to_string())?;
        let threads = listed["threads"].as_array_mut().unwrap();
        let gone = |thread: &Value| !self.doc.exists(&ObjectId::from_string(thread["anchor"]["ids"][0].as_str().unwrap()));
        if self.fault == Fault::DropsWithItsPlace {
            threads.retain(|thread| !gone(thread));
        }
        for thread in threads.iter_mut() {
            if gone(thread) && self.fault != Fault::HidesThatItsPlaceIsGone {
                thread["orphaned"] = json!(true);
            }
        }
        Ok(if self.fault == Fault::BareList { listed["threads"].take() } else { listed })
    }
}

impl CommentKit for List {
    fn places(&mut self) -> Result<CommentPlaces, String> {
        Ok(CommentPlaces {
            anchor: json!({ "ids": ["milk"] }),
            elsewhere: json!({ "ids": ["bread"] }),
            editor: None,
            orphan: Orphan::After(vec![("item.delete".into(), json!({ "id": "milk" }))]),
        })
    }

    fn run(&mut self, caller: CommentCaller, command: &str, mut params: Value) -> Result<Value, String> {
        let (origin, scope) = match caller {
            CommentCaller::Agent => (Origin::agent("person:local"), UndoScope::Agent),
            CommentCaller::Person => (Origin::person("person:local"), UndoScope::Person),
        };
        match command {
            "comment.list" => return self.listed(params),
            "edit.undo" if self.fault == Fault::KeepsOnUndo => return Ok(json!({})),
            "edit.undo" => return self.doc.undo_in(scope).map(|_| json!({})).map_err(|error| error.to_string()),
            "item.delete" => {
                let id = ObjectId::from_string(params["id"].as_str().unwrap());
                return self.transact(&origin, |tx| tx.delete(&id).map(|()| json!({})).map_err(KitError::from));
            }
            _ => {}
        }
        let mut by = Caller::at(&origin, "2026-12-26T09:30:00Z").with_role(self.role);
        let fields = params.as_object_mut().unwrap();
        match self.fault {
            Fault::TakesTheSelection if command == "comment.add" => {
                let selected = self.selected.clone().unwrap_or(Value::Null);
                fields.entry("anchor").or_insert(selected);
            }
            Fault::TakesAnotherForm => {
                if let Some(thread) = fields.remove("thread") {
                    fields.insert("id".into(), thread);
                }
            }
            Fault::TakesAName => by.name = fields.get("name").and_then(Value::as_str).map(str::to_owned),
            Fault::AnyoneEdits if command == "comment.edit" => by.principal = "person:local".into(),
            Fault::IgnoresTheRole => by.role = Role::Edit,
            Fault::FirstTakesTheThread if command == "comment.delete" => {
                let listed = comments::list(&self.doc, &json!({})).unwrap();
                let whole = listed["threads"].as_array().unwrap().iter().find(|thread| fields.get("id") == Some(&thread["comments"][0]["id"]));
                if let Some(thread) = whole {
                    fields.insert("id".into(), thread["id"].clone());
                }
            }
            _ => {}
        }
        let command = command.to_owned();
        let answer = self.transact(&origin, |tx| comments::write(tx, &command, &params, &by, &Items))?;
        Ok(if self.fault == Fault::AnswersNull && answer == json!({}) { Value::Null } else { answer })
    }

    fn set_role(&mut self, role: Role) -> Result<(), String> {
        self.role = role;
        Ok(())
    }

    fn select(&mut self, anchor: &Value) -> Result<(), String> {
        self.selected = Some(anchor.clone());
        Ok(())
    }

    fn reopen(&mut self) -> Result<(), String> {
        if self.fault == Fault::Forgets {
            *self = Self::new(self.fault);
            return Ok(());
        }
        let bytes = self.doc.snapshot().map_err(|error| error.to_string())?;
        self.doc = KdmState::load(schema(), &bytes, ActorId::random()).map_err(|error| error.to_string())?;
        Ok(())
    }
}

/// The shared implementation keeps the contract, a kit adding only that a place is gone.
#[test]
fn the_shared_comment_commands_keep_the_contract() {
    check_comments(|| Ok(List::new(Fault::None))).unwrap_or_else(|failures| panic!("{failures:#?}"));
}

/// Each way a kit answered an agent wrongly is a failure of its part, in words that say what is
/// wrong: another author's reply deleted with the first comment, a comment put on the person's
/// selection, `null` for `{}`, a bare list.
#[test]
fn each_way_to_go_wrong_is_a_failure_of_its_part() {
    for (fault, part, says) in [
        (Fault::AnswersNull, "answers", "comment.edit answers null, not {}"),
        (Fault::BareList, "answers", "not {\"threads\": [...]}"),
        (Fault::IgnoresTheAuthor, "answers", "comment.list {author} lists a thread that author did not write in"),
        (Fault::TakesTheSelection, "refusals", "comment.add {\"body\":\"Where?\"} ran"),
        (Fault::TakesAnotherForm, "refusals", "it is refused, naming \"id\""),
        (Fault::TakesAName, "refusals", "it is refused, naming \"name\""),
        (Fault::FirstTakesTheThread, "delete", "deleting the first comment took the thread with its replies"),
        (Fault::AnyoneEdits, "rights of an editor", "it is refused, naming \"only its author\""),
        (Fault::IgnoresTheRole, "rights of a commenter", "it is refused, naming \"only its author\""),
        (Fault::IgnoresTheRole, "rights of a viewer", "it is refused, naming \"read-only\""),
        (Fault::Forgets, "reopen", "is not there after a save and an open"),
        (Fault::KeepsOnUndo, "undo", "an undo left the comment the agent had just written"),
        (Fault::DropsWithItsPlace, "orphan", "the thread went with its place"),
        (Fault::HidesThatItsPlaceIsGone, "orphan", "is not `orphaned`"),
    ] {
        let failures = check_comments(|| Ok(List::new(fault))).err().unwrap_or_default();
        assert!(failures.iter().any(|failure| failure.starts_with(&format!("{part}: ")) && failure.contains(says)), "{fault:?}: {failures:#?}");
    }
}

/// A kit that says neither how its anchor's object goes nor why it cannot is told; one that gives
/// the reason passes, and so does one whose comments are no undo steps.
#[test]
fn a_kit_says_why_a_part_does_not_apply() {
    struct Told(List, Orphan, bool);
    impl CommentKit for Told {
        fn places(&mut self) -> Result<CommentPlaces, String> {
            Ok(CommentPlaces { orphan: self.1.clone(), ..self.0.places()? })
        }
        fn run(&mut self, caller: CommentCaller, command: &str, params: Value) -> Result<Value, String> {
            self.0.run(caller, command, params)
        }
        fn set_role(&mut self, role: Role) -> Result<(), String> {
            self.0.set_role(role)
        }
        fn reopen(&mut self) -> Result<(), String> {
            self.0.reopen()
        }
        fn undoes(&self) -> bool {
            self.2
        }
    }
    let failures = |orphan: &Orphan, fault, undoes| check_comments(|| Ok(Told(List::new(fault), orphan.clone(), undoes))).err().unwrap_or_default();
    assert_eq!(failures(&Orphan::Never("the file keeps a comment inside its page"), Fault::None, true), Vec::<String>::new());
    let untold = failures(&Orphan::After(Vec::new()), Fault::None, true);
    assert!(untold.len() == 1 && untold[0].starts_with("orphan: the kit neither names the steps"), "{untold:#?}");
    let never = Orphan::Never("the file keeps a comment inside its page");
    assert_eq!(failures(&never, Fault::KeepsOnUndo, false), Vec::<String>::new());
    let undone = failures(&never, Fault::None, false);
    assert!(undone.iter().any(|failure| failure.starts_with("undo: an undo took a comment")), "{undone:#?}");
}

/// A parameter's name is a word of its own in a refusal: `id` is not in `invalid`.
#[test]
fn a_refusal_names_a_parameter_as_a_word() {
    assert!(names("invalid-params: `id` is the thread's id", "id"));
    assert!(names("missing id", "id") && names("a thread's id starts with `thread:`", THREAD));
    assert!(!names("invalid-params: no such command", "id"));
    assert!(!names("invalid thread \"12\"", THREAD));
}
