//! The step of an edit whose next value takes its place, or that is given up (a dialog's preview, a
//! drag): `KdmState::undo_step` numbers it, and `KdmState::take_back_step` takes back that step and
//! no other, without leaving it to redo (case regressions/issue-live-step-replaced-at-once).

use std::sync::Arc;

use kition_kdm::{ActorId, DocId, KdmState, ObjectId, Origin, Schema, UndoScope};
use serde_json::{Value, json};

mod common;
use common::{fields, person, schema};

const PERSON: UndoScope = UndoScope::Person;

fn agent() -> Origin {
    Origin::agent("user:test").with_label("ai/run")
}

fn actor(id: u64) -> ActorId {
    ActorId::from_u64(id).unwrap()
}

/// A page "old" and a shape at x 10, made before undo history starts; `(state, page, shape)`.
fn document() -> (KdmState, ObjectId, ObjectId) {
    let (kdm_state, (page, shape)) = KdmState::create_with(schema(), DocId::new(), actor(1), &Origin::system("import"), |tx| {
        let page = tx.create("Page", fields(json!({ "title": "old" })))?;
        let shape = tx.create("Shape", fields(json!({ "kind": "rect", "x": 10, "y": 20 })))?;
        Ok((page, shape))
    })
    .unwrap();
    (kdm_state, page, shape)
}

fn set(kdm_state: &mut KdmState, origin: &Origin, id: &ObjectId, field: &str, value: serde_json::Value) {
    kdm_state.transact(origin, |tx| tx.set(id, field, value)).unwrap();
}

#[test]
fn a_step_taken_back_is_not_left_to_redo() {
    let (mut kdm_state, page, shape) = document();
    assert_eq!(kdm_state.undo_step(PERSON), 0);
    set(&mut kdm_state, &person(), &page, "title", json!("first"));
    let first = kdm_state.undo_step(PERSON);
    for x in [50, 60, 70] {
        set(&mut kdm_state, &person(), &shape, "x", json!(x));
        let step = kdm_state.undo_step(PERSON);
        assert!(step > first);
        assert!(kdm_state.take_back_step(PERSON, step).unwrap());
        assert_eq!(kdm_state.get(&shape, "x").unwrap(), json!(10));
        assert_eq!((kdm_state.undo_step(PERSON), kdm_state.can_redo()), (first, false));
        // It is gone, so it is taken back once.
        assert!(!kdm_state.take_back_step(PERSON, step).unwrap());
    }
    assert_eq!(kdm_state.get(&page, "title").unwrap(), json!("first"));
    assert!(kdm_state.undo().unwrap().is_done());
    assert_eq!(kdm_state.get(&page, "title").unwrap(), json!("old"));
}

#[test]
fn only_the_last_step_is_taken_back() {
    let (mut kdm_state, page, shape) = document();
    set(&mut kdm_state, &person(), &shape, "x", json!(50));
    let step = kdm_state.undo_step(PERSON);
    set(&mut kdm_state, &person(), &page, "title", json!("since"));
    let version = kdm_state.version();
    assert!(!kdm_state.take_back_step(PERSON, step).unwrap());
    assert!(!kdm_state.take_back_step(PERSON, 0).unwrap());
    assert_eq!((kdm_state.version(), kdm_state.undo_depth(PERSON)), (version, 2));
    // Undone and redone, it is another step: what was undone is the person's own doing.
    kdm_state.undo().unwrap();
    assert_eq!(kdm_state.undo_step(PERSON), step);
    kdm_state.undo().unwrap();
    kdm_state.redo().unwrap();
    assert!(kdm_state.undo_step(PERSON) > step);
    assert!(!kdm_state.take_back_step(PERSON, step).unwrap());
    assert_eq!(kdm_state.get(&shape, "x").unwrap(), json!(50));
}

#[test]
fn what_is_no_step_of_the_person_neither_stands_in_the_way_nor_goes_with_it() {
    let (mut kdm_state, page, shape) = document();
    let mut other = kdm_state.fork(actor(2)).unwrap();
    set(&mut kdm_state, &person(), &shape, "x", json!(50));
    let step = kdm_state.undo_step(PERSON);
    // An agent's step on the same document, and a host's own change.
    set(&mut kdm_state, &agent(), &shape, "y", json!(99));
    set(&mut kdm_state, &Origin::system("repair"), &page, "title", json!("theirs"));
    assert_eq!(kdm_state.undo_step(PERSON), step);
    assert!(kdm_state.take_back_step(PERSON, step).unwrap());
    assert_eq!((kdm_state.get(&shape, "x").unwrap(), kdm_state.get(&shape, "y").unwrap()), (json!(10), json!(99)));
    assert_eq!(kdm_state.get(&page, "title").unwrap(), json!("theirs"));
    assert!(kdm_state.can_undo_in(UndoScope::Agent) && !kdm_state.can_undo() && !kdm_state.can_redo());
    // The whole line imports elsewhere: a step taken back is a change like any other.
    let since = other.version();
    other.import_changes(&kdm_state.export_changes(&since).unwrap()).unwrap();
    assert_eq!(other.state_json().unwrap(), kdm_state.state_json().unwrap());
}

#[test]
fn a_step_with_nothing_left_takes_none_below_it_along() {
    let (mut kdm_state, page, shape) = document();
    set(&mut kdm_state, &person(), &page, "title", json!("first"));
    let first = kdm_state.undo_step(PERSON);
    set(&mut kdm_state, &person(), &shape, "x", json!(50));
    let step = kdm_state.undo_step(PERSON);
    kdm_state.transact(&agent(), |tx| tx.delete(&shape)).unwrap();
    // An undo would pass over it and take back the title.
    assert!(kdm_state.take_back_step(PERSON, step).unwrap());
    assert_eq!(kdm_state.get(&page, "title").unwrap(), json!("first"));
    assert_eq!((kdm_state.undo_step(PERSON), kdm_state.can_redo()), (first, false));
}

/// A document two people edit live: the person's editor and a peer's.
fn live() -> (KdmState, KdmState, ObjectId, ObjectId) {
    let (line, page, shape) = document();
    let editor = |id: u64| {
        let mut kdm_state = line.fork(actor(id)).unwrap();
        kdm_state.start_live(0).unwrap();
        kdm_state
    };
    (editor(2), editor(3), page, shape)
}

fn submit(author: &mut KdmState, peer: &mut KdmState, seq: u64) {
    let bytes = author.export_live().unwrap();
    author.accept_live(seq, &bytes).unwrap();
    peer.receive_live(seq, &bytes).unwrap();
}

#[test]
fn in_live_editing_a_step_keeps_its_number_whatever_the_server_agrees_to() {
    let (mut mine, mut peer, page, shape) = live();
    set(&mut mine, &person(), &page, "title", json!("first"));
    let first = mine.undo_step(PERSON);
    set(&mut mine, &person(), &shape, "x", json!(50));
    let step = mine.undo_step(PERSON);
    // A peer's change comes in under both, then the server agrees to both in one batch, which
    // makes them one step for the person's Undo.
    set(&mut peer, &person(), &shape, "y", json!(99));
    submit(&mut peer, &mut mine, 1);
    assert_eq!(mine.undo_step(PERSON), step);
    submit(&mut mine, &mut peer, 2);
    assert_eq!((mine.undo_step(PERSON), mine.undo_depth(PERSON)), (step, 1));

    assert!(mine.take_back_step(PERSON, step).unwrap());
    assert_eq!((mine.get(&shape, "x").unwrap(), mine.get(&shape, "y").unwrap()), (json!(10), json!(99)));
    assert_eq!(mine.get(&page, "title").unwrap(), json!("first"));
    assert_eq!((mine.undo_step(PERSON), mine.can_redo()), (first, false));
    submit(&mut mine, &mut peer, 3);
    assert_eq!(mine.snapshot().unwrap(), peer.snapshot().unwrap());
    assert!(mine.undo().unwrap().is_done());
    assert_eq!(mine.get(&page, "title").unwrap(), json!("old"));
}

#[test]
fn a_group_the_server_agreed_to_in_part_is_taken_back_whole() {
    let (mut mine, mut peer, page, shape) = live();
    mine.begin_undo_group().unwrap();
    set(&mut mine, &person(), &page, "title", json!("group"));
    let step = mine.undo_step(PERSON);
    let first = mine.export_live().unwrap();
    set(&mut mine, &person(), &shape, "x", json!(50));
    assert_eq!(mine.undo_step(PERSON), step);
    mine.accept_live(1, &first).unwrap();
    peer.receive_live(1, &first).unwrap();
    mine.end_undo_group();
    assert!(mine.take_back_step(PERSON, step).unwrap());
    assert_eq!((mine.get(&page, "title").unwrap(), mine.get(&shape, "x").unwrap()), (json!("old"), json!(10)));
    assert!(!mine.can_undo() && !mine.can_redo());
}

#[test]
fn a_number_is_never_given_twice() {
    let (mut kdm_state, page, _) = document();
    set(&mut kdm_state, &person(), &page, "title", json!("before"));
    let before = kdm_state.undo_step(PERSON);
    // Live editing starts with an empty history.
    kdm_state.start_live(0).unwrap();
    assert_eq!(kdm_state.undo_step(PERSON), 0);
    set(&mut kdm_state, &person(), &page, "title", json!("live"));
    assert!(kdm_state.undo_step(PERSON) > before);
    assert!(!kdm_state.take_back_step(PERSON, before).unwrap());
    assert_eq!(kdm_state.get(&page, "title").unwrap(), json!("live"));
}

/// Two editors of one document, and the objects whose title, cell `k` and marked label they both
/// write.
struct Both {
    mine: KdmState,
    peer: KdmState,
    page: ObjectId,
    sheet: ObjectId,
    shape: ObjectId,
}

fn both() -> Both {
    let mut schema: Value = serde_json::from_str(include_str!("fixtures/test-schema.json")).unwrap();
    schema["types"]["Shape"]["fields"]["label"]["marks"] = json!({ "color": { "expand": "none" } });
    let schema = Arc::new(Schema::parse(&schema.to_string()).unwrap());
    let (line, (page, sheet, shape)) = KdmState::create_with(schema, DocId::new(), actor(1), &Origin::system("import"), |tx| {
        let page = tx.create("Page", fields(json!({ "title": "before" })))?;
        let sheet = tx.create("Sheet", fields(json!({})))?;
        tx.map_set(&sheet, "cells", "k", json!("before"))?;
        let shape = tx.create("Shape", fields(json!({ "kind": "rect", "x": 0, "y": 0 })))?;
        tx.text_insert(&shape, "label", 0, "abcd")?;
        tx.text_mark(&shape, "label", 0, 4, "color", json!("before"))?;
        Ok((page, sheet, shape))
    })
    .unwrap();
    let editor = |id: u64| {
        let mut kdm_state = line.fork(actor(id)).unwrap();
        kdm_state.start_live(0).unwrap();
        kdm_state
    };
    Both { mine: editor(2), peer: editor(3), page, sheet, shape }
}

impl Both {
    /// Writes `value` to the title, to the cell and as the mark of the label's characters 1 and 2.
    fn write(&mut self, by_me: bool, value: &str) -> u64 {
        let Self { mine, peer, page, sheet, shape } = self;
        let kdm_state = if by_me { mine } else { peer };
        kdm_state
            .transact(&person(), |tx| {
                tx.set(page, "title", json!(value))?;
                tx.map_set(sheet, "cells", "k", json!(value))?;
                tx.text_mark(shape, "label", 1, 3, "color", json!(value))
            })
            .unwrap();
        kdm_state.undo_step(PERSON)
    }

    fn values(&self, kdm_state: &KdmState) -> (Value, Value, Vec<(String, Value)>) {
        let marks = kdm_state.text_delta(&self.shape, "label").unwrap();
        let marks = marks.into_iter().map(|run| (run.insert, run.attributes.get("color").cloned().unwrap_or(Value::Null))).collect();
        (kdm_state.get(&self.page, "title").unwrap(), kdm_state.map_get(&self.sheet, "cells", "k").unwrap(), marks)
    }

    fn assert_mine(&self, value: &str, when: &str) {
        assert_eq!(self.values(&self.mine), written(value), "{when}");
    }

    /// The server agrees to what is still pending of mine, and both editors hold the same document.
    fn converge(&mut self, seq: u64, value: &str, when: &str) {
        let pending: Value = serde_json::from_slice(&self.mine.export_live().unwrap()).unwrap();
        if !pending["changes"].as_array().unwrap().is_empty() {
            submit(&mut self.mine, &mut self.peer, seq);
        }
        self.assert_mine(value, when);
        assert_eq!(self.mine.snapshot().unwrap(), self.peer.snapshot().unwrap(), "{when}");
    }
}

fn written(value: &str) -> (Value, Value, Vec<(String, Value)>) {
    let marks = if value == "before" {
        vec![("abcd".to_owned(), json!("before"))]
    } else {
        vec![("a".to_owned(), json!("before")), ("bc".to_owned(), json!(value)), ("d".to_owned(), json!("before"))]
    };
    (json!(value), json!(value), marks)
}

#[test]
fn in_live_editing_a_value_of_another_editor_stays_when_the_step_is_taken_back() {
    for order in
        ["agreed before theirs", "agreed after theirs", "pending over theirs", "agreed before theirs, taken back first", "pending, taken back first"]
    {
        let mut both = both();
        let step = both.write(true, "mine");
        if order.starts_with("agreed before") {
            submit(&mut both.mine, &mut both.peer, 1);
        }
        let first = order.ends_with("taken back first");
        if first {
            assert!(both.mine.take_back_step(PERSON, step).unwrap(), "{order}");
            both.assert_mine("before", order);
        }
        both.write(false, "theirs");
        let next = if order.starts_with("agreed before") { 2 } else { 1 };
        submit(&mut both.peer, &mut both.mine, next);
        if order.starts_with("agreed after") {
            submit(&mut both.mine, &mut both.peer, 2);
        }
        if !first {
            // Written after theirs, mine is what the document shows until it is given up.
            both.assert_mine(if order.starts_with("agreed before") { "theirs" } else { "mine" }, order);
            assert!(both.mine.take_back_step(PERSON, step).unwrap(), "{order}");
        }
        both.assert_mine("theirs", order);
        assert!(!both.mine.can_undo() && !both.mine.can_redo(), "{order}");
        both.converge(if order.starts_with("agreed after") { 3 } else { next + 1 }, "theirs", order);
    }
}

#[test]
fn in_live_editing_a_value_that_comes_during_a_preview_is_there_when_it_ends() {
    let mut both = both();
    // Each value of the dialog takes the last one's place, with nothing agreed to yet.
    let mut step = both.write(true, "first");
    for value in ["second", "third"] {
        assert!(both.mine.take_back_step(PERSON, step).unwrap());
        step = both.write(true, value);
    }
    both.write(false, "theirs");
    submit(&mut both.peer, &mut both.mine, 1);
    both.assert_mine("third", "the preview goes on");
    // One more value, then Cancel.
    assert!(both.mine.take_back_step(PERSON, step).unwrap());
    step = both.write(true, "fourth");
    assert!(both.mine.take_back_step(PERSON, step).unwrap());
    both.assert_mine("theirs", "the preview was given up");
    assert!(!both.mine.can_undo() && !both.mine.can_redo());
    both.converge(2, "theirs", "all agreed");
}

#[test]
fn a_mark_another_editor_wrote_over_a_part_of_the_step_stays_there() {
    let Both { mut mine, mut peer, shape, .. } = both();
    mine.transact(&person(), |tx| tx.text_mark(&shape, "label", 0, 4, "color", json!("mine"))).unwrap();
    let step = mine.undo_step(PERSON);
    submit(&mut mine, &mut peer, 1);
    peer.transact(&person(), |tx| {
        tx.text_insert(&shape, "label", 0, "+")?;
        tx.text_mark(&shape, "label", 3, 5, "color", json!("theirs"))
    })
    .unwrap();
    submit(&mut peer, &mut mine, 2);
    assert!(mine.take_back_step(PERSON, step).unwrap());
    let marks = |kdm_state: &KdmState| {
        let runs = kdm_state.text_delta(&shape, "label").unwrap();
        runs.into_iter().filter(|run| run.insert != "+").map(|run| (run.insert, run.attributes.get("color").cloned())).collect::<Vec<_>>()
    };
    assert_eq!(marks(&mine), vec![("ab".to_owned(), Some(json!("before"))), ("cd".to_owned(), Some(json!("theirs")))]);
    submit(&mut mine, &mut peer, 3);
    assert_eq!(mine.snapshot().unwrap(), peer.snapshot().unwrap());
}

/// The person's Undo is not that: it puts back what the author saw (rule L8).
#[test]
fn an_undo_in_live_editing_still_puts_back_what_the_author_saw() {
    let mut both = both();
    both.write(true, "mine");
    submit(&mut both.mine, &mut both.peer, 1);
    both.write(false, "theirs");
    submit(&mut both.peer, &mut both.mine, 2);
    assert!(both.mine.undo().unwrap().is_done());
    both.assert_mine("before", "undone");
    both.converge(3, "before", "undone and agreed");
}
