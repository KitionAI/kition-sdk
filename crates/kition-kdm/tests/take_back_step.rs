//! The step of an edit whose next value takes its place, or that is given up (a dialog's preview, a
//! drag): `KdmState::undo_step` numbers it, and `KdmState::take_back_step` takes back that step and
//! no other, without leaving it to redo (case regressions/issue-live-step-replaced-at-once).

use kition_kdm::{ActorId, DocId, KdmState, ObjectId, Origin, UndoScope};
use serde_json::json;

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
