//! A bookkeeping field (`KitModel` M4d) is no content: the time a kit stamps on a record refuses
//! no draft's merge, and only goes on, whoever's clock is slow and whoever undoes (data model 6.6,
//! rules D3 and D8, L5, L6 and L8).

mod common;

use std::sync::Arc;

use common::{fields, person};
use kition_kdm::{ActorId, DocId, KdmError, KdmState, ObjectId, Origin, Schema, Tx, UndoScope};
use serde_json::{Value, json};

/// The time a record is made, and later ones.
const MADE: &str = "2026-12-24T10:00:00.000Z";
const AT_05: &str = "2026-12-24T10:05:00.000Z";
const AT_06: &str = "2026-12-24T10:06:00.000Z";
const AT_07: &str = "2026-12-24T10:07:00.000Z";
const AT_08: &str = "2026-12-24T10:08:00.000Z";
/// 10:06 on a clock five minutes slow, and on one an hour slow.
const BEHIND_06: &str = "2026-12-24T10:01:00.000Z";
const SLOW_06: &str = "2026-12-24T09:06:00.000Z";
const SLOW_08: &str = "2026-12-24T09:08:00.000Z";

fn actor(n: u64) -> ActorId {
    ActorId::from_u64(n).expect("actor")
}

fn agent() -> Origin {
    Origin::agent("user:test")
}

struct Document {
    line: KdmState,
    table: ObjectId,
    records: Vec<ObjectId>,
}

/// A table with two records, each made (and so last changed) at [`MADE`].
fn document() -> Document {
    let schema = json!({
        "kdm": 1, "kit": "kit.test", "schemaVersion": 1, "root": "Table",
        "types": {
            "Table": { "fields": { "records": { "kind": "list", "of": "Record" } } },
            "Record": { "fields": {
                "title": { "kind": "string", "optional": true },
                "notes": { "kind": "string", "optional": true },
                "cells": { "kind": "map" },
                "updatedAt": { "kind": "string", "optional": true, "bookkeeping": true },
                "editor": { "kind": "json", "optional": true, "bookkeeping": true },
                "log": { "kind": "text", "bookkeeping": true },
                "seen": { "kind": "map", "bookkeeping": true }
            } }
        }
    });
    let schema = Arc::new(Schema::parse(&schema.to_string()).expect("schema"));
    let (line, (table, records)) = KdmState::create_with(schema, DocId::new(), actor(1), &Origin::system("test"), |tx| {
        let table = tx.create("Table", fields(json!({})))?;
        let mut records = Vec::new();
        for at in 0..2 {
            let record = tx.create("Record", fields(json!({ "title": format!("record {at}"), "notes": "", "updatedAt": MADE })))?;
            tx.list_insert(&table, "records", at, &record)?;
            records.push(record);
        }
        Ok((table, records))
    })
    .expect("document");
    Document { line, table, records }
}

/// Writes a cell as a kit does: the value, and the record's time in the same step.
fn write(state: &mut KdmState, origin: &Origin, record: &ObjectId, cell: &str, value: &str, now: &str) {
    state
        .transact(origin, |tx| {
            tx.set(record, cell, json!(value))?;
            tx.stamp(record, "updatedAt", json!(now)).map(|_| ())
        })
        .expect("write");
}

/// Stamps a record's time, in a change of its own.
fn stamp(state: &mut KdmState, record: &ObjectId, value: &str) {
    state.transact(&Origin::system("times"), |tx| tx.stamp(record, "updatedAt", json!(value)).map(|_| ())).expect("stamp");
}

/// Takes the table's first record out and deletes it.
fn remove(state: &mut KdmState, table: &ObjectId, record: &ObjectId) {
    state
        .transact(&person(), |tx| {
            tx.list_remove(table, "records", 0)?;
            tx.delete(record)
        })
        .expect("delete");
}

/// Makes a record under an id of the caller's, in no list.
fn make(state: &mut KdmState, id: &ObjectId, updated: &str) {
    let given = fields(json!({ "title": "made", "updatedAt": updated }));
    state.transact(&person(), |tx| tx.create_with_id("Record", id, given).map(|_| ())).expect("make");
}

fn get(state: &KdmState, record: &ObjectId, field: &str) -> Value {
    state.get(record, field).expect("a field")
}

/// Merges `draft` into `line` after its version `base`, and takes the merge back and again.
fn merge(line: &mut KdmState, draft: &KdmState, base: &kition_kdm::Version) {
    let changes = draft.export_changes(base).expect("export");
    assert_eq!(line.merge_conflicts(&changes).expect("conflicts"), Vec::new());
    let before = line.state_json().expect("state");
    let preview = line.merged_state(&changes).expect("preview");
    line.merge_changes(&changes, &agent()).expect("merge");
    let merged = line.state_json().expect("state");
    assert_eq!(merged, preview);
    if merged != before {
        line.undo().expect("undo");
        assert_eq!(line.state_json().expect("state"), before, "one undo gives back the state before the merge, its times too");
        line.redo().expect("redo");
        assert_eq!(line.state_json().expect("state"), merged);
    }
}

#[test]
fn a_draft_and_a_person_change_different_cells_of_one_record() {
    // The person writes before the draft's last write, after it, and in the same millisecond.
    for (drafted, written, later) in [(AT_07, AT_06, AT_07), (AT_06, AT_07, AT_07), (AT_06, AT_06, AT_06)] {
        for at in 0..2 {
            let Document { mut line, records, .. } = document();
            let base = line.version();
            let mut draft = line.fork(actor(2)).expect("fork");
            write(&mut draft, &agent(), &records[0], "notes", "drafted", drafted);
            write(&mut line, &person(), &records[at], "title", "written", written);
            merge(&mut line, &draft, &base);
            assert_eq!(get(&line, &records[0], "notes"), "drafted");
            assert_eq!(get(&line, &records[at], "title"), "written");
            assert_eq!(get(&line, &records[0], "updatedAt"), if at == 0 { later } else { drafted });
        }
    }
}

#[test]
fn a_draft_and_a_person_change_the_same_cell() {
    let Document { mut line, records, .. } = document();
    let base = line.version();
    let mut draft = line.fork(actor(2)).expect("fork");
    write(&mut draft, &agent(), &records[0], "notes", "drafted", AT_06);
    write(&mut line, &person(), &records[0], "notes", "written", AT_07);
    let changes = draft.export_changes(&base).expect("export");
    // The cell collides, and the time does not.
    let conflicts = line.merge_conflicts(&changes).expect("conflicts");
    assert_eq!(conflicts.len(), 1, "{conflicts:?}");
    assert_eq!((conflicts[0].rule, conflicts[0].field.as_deref()), ("D3", Some("notes")));
    assert!(matches!(line.merge_changes(&changes, &agent()), Err(KdmError::Stale(message)) if !message.contains("updatedAt")));
    assert_eq!((get(&line, &records[0], "notes"), get(&line, &records[0], "updatedAt")), (json!("written"), json!(AT_07)));
}

#[test]
fn a_bookkeeping_field_of_another_kind_collides_no_more_than_a_time() {
    let Document { mut line, records, .. } = document();
    let record = &records[0];
    line.transact(&person(), |tx| tx.map_set(record, "seen", "both", json!(1))).expect("seen");
    let base = line.version();
    let mut draft = line.fork(actor(2)).expect("fork");
    let stamp = |tx: &mut Tx<'_>, who: &str, both: i64| {
        tx.set(record, "editor", json!({ "name": who }))?;
        tx.text_insert(record, "log", 0, who)?;
        tx.map_set(record, "seen", "both", json!(both))?;
        tx.map_set(record, "seen", who, json!(1))
    };
    draft.transact(&agent(), |tx| stamp(tx, "agent", 9)).expect("draft");
    line.transact(&person(), |tx| stamp(tx, "person", 5)).expect("write");
    merge(&mut line, &draft, &base);
    // Values with no order in time: the document's. By key of a map: the later number.
    assert_eq!(get(&line, record, "editor"), json!({ "name": "person" }));
    assert_eq!(line.text(record, "log").expect("text"), "person");
    assert_eq!(line.map_get(record, "seen", "both").expect("key"), json!(9));
    assert_eq!(line.map_get(record, "seen", "agent").expect("key"), json!(1));
    assert_eq!(line.map_get(record, "seen", "person").expect("key"), json!(1));
}

#[test]
fn a_stamp_alone_is_no_change_of_a_deleted_record() {
    // The draft deletes a record the document only stamped, and the other way round.
    for draft_deletes in [true, false] {
        let Document { mut line, table, records } = document();
        let base = line.version();
        let mut draft = line.fork(actor(2)).expect("fork");
        let (deleting, stamping) = if draft_deletes { (&mut draft, &mut line) } else { (&mut line, &mut draft) };
        remove(deleting, &table, &records[0]);
        stamp(stamping, &records[0], AT_06);
        merge(&mut line, &draft, &base);
        assert!(!line.exists(&records[0]));
        assert_eq!(line.list(&table, "records").expect("records"), [records[1].clone()]);
    }
    // A change of content still collides (D8).
    let Document { mut line, table, records } = document();
    let base = line.version();
    let mut draft = line.fork(actor(2)).expect("fork");
    remove(&mut draft, &table, &records[0]);
    write(&mut line, &person(), &records[0], "title", "written", AT_06);
    let conflicts = line.merge_conflicts(&draft.export_changes(&base).expect("export")).expect("conflicts");
    assert_eq!(conflicts.iter().map(|conflict| conflict.rule).collect::<Vec<_>>(), ["D8"]);
}

/// A draft deletes a record and takes that back while the document stamps the record: the record
/// comes back with the document's bookkeeping, and with the draft's own later time where it has one.
#[test]
fn a_deletion_the_draft_took_back_brings_no_earlier_time_with_it() {
    for (drafted, later) in [(None, AT_07), (Some(AT_06), AT_07), (Some(AT_08), AT_08)] {
        let Document { mut line, table, records } = document();
        let record = &records[0];
        let keep = |tx: &mut Tx<'_>, who: &str, both: i64| {
            tx.set(record, "editor", json!({ "name": who }))?;
            tx.text_insert(record, "log", 0, who)?;
            tx.map_set(record, "seen", "both", json!(both))
        };
        line.transact(&person(), |tx| keep(tx, "first", 1)).expect("before the draft");
        let base = line.version();
        let mut draft = line.fork(actor(2)).expect("fork");
        remove(&mut draft, &table, record);
        assert!(draft.undo().expect("undo").is_done());
        assert_eq!(get(&draft, record, "updatedAt"), MADE);
        if let Some(time) = drafted {
            write(&mut draft, &agent(), record, "notes", "drafted", time);
        }
        line.transact(&person(), |tx| {
            tx.stamp(record, "updatedAt", json!(AT_07))?;
            keep(tx, "second ", 5)
        })
        .expect("stamp");
        merge(&mut line, &draft, &base);
        assert_eq!(get(&line, record, "updatedAt"), later, "the draft wrote at {drafted:?}");
        assert_eq!(get(&line, record, "notes"), if drafted.is_some() { "drafted" } else { "" });
        assert_eq!(get(&line, record, "editor"), json!({ "name": "second " }));
        assert_eq!(line.text(record, "log").expect("text"), "second first");
        assert_eq!(line.map_get(record, "seen", "both").expect("key"), json!(5));
        assert_eq!(line.list(&table, "records").expect("records"), records);
    }
    // The document did not touch the record: the draft's own time, and its words, as they are.
    let Document { mut line, table, records } = document();
    let base = line.version();
    let mut draft = line.fork(actor(2)).expect("fork");
    draft.transact(&person(), |tx| tx.text_insert(&records[0], "log", 0, "draft")).expect("log");
    remove(&mut draft, &table, &records[0]);
    assert!(draft.undo().expect("undo").is_done());
    write(&mut draft, &agent(), &records[0], "notes", "drafted", AT_06);
    write(&mut line, &person(), &records[1], "title", "written", AT_07);
    merge(&mut line, &draft, &base);
    assert_eq!((get(&line, &records[0], "notes"), get(&line, &records[0], "updatedAt")), (json!("drafted"), json!(AT_06)));
    assert_eq!(line.text(&records[0], "log").expect("text"), "draft");
}

/// Both sides make one record (an id that comes from its place) at two times: the later one stays,
/// whichever side has it, and over a value that is no time.
#[test]
fn a_record_both_sides_made_has_the_later_time() {
    let id = ObjectId::from_string("row-9");
    for (drafted, stamped, written, stays) in [
        (AT_07, None, AT_05, AT_07),
        (AT_05, None, AT_07, AT_07),
        (AT_05, Some(AT_06), AT_07, AT_07),
        (AT_05, Some(AT_08), AT_07, AT_08),
        (AT_05, None, AT_05, AT_05),
        (AT_05, None, "unknown", AT_05),
        ("unknown", None, AT_05, AT_05),
        ("unknown", None, "none", "none"),
    ] {
        let Document { mut line, .. } = document();
        let base = line.version();
        let mut draft = line.fork(actor(2)).expect("fork");
        make(&mut draft, &id, drafted);
        if let Some(time) = stamped {
            stamp(&mut draft, &id, time);
        }
        make(&mut line, &id, written);
        merge(&mut line, &draft, &base);
        assert_eq!(get(&line, &id, "updatedAt"), stays, "the draft {drafted} {stamped:?}, the document {written}");
        assert_eq!(get(&line, &id, "title"), "made");
    }
}

/// The record's time is a word that is no time at version v, and each side then writes one.
#[test]
fn a_value_that_is_no_time_gives_way_to_a_time_in_a_merge() {
    for (drafted, written, stays) in [(AT_06, AT_07, AT_07), (AT_07, AT_06, AT_07), ("none", AT_06, AT_06), (AT_06, "none", AT_06)] {
        let Document { mut line, records, .. } = document();
        let set = |state: &mut KdmState, value: &str| {
            state.transact(&person(), |tx| tx.set(&records[0], "updatedAt", json!(value))).expect("set");
        };
        set(&mut line, "unknown");
        let base = line.version();
        let mut draft = line.fork(actor(2)).expect("fork");
        set(&mut draft, drafted);
        set(&mut line, written);
        merge(&mut line, &draft, &base);
        assert_eq!(get(&line, &records[0], "updatedAt"), stays, "the draft {drafted}, the document {written}");
    }
}

#[test]
fn a_draft_submitted_twice_changes_nothing_the_second_time() {
    let id = ObjectId::from_string("row-9");
    // The document's own times are earlier than the draft's, and later.
    for written in [AT_05, AT_08] {
        let Document { mut line, table, records } = document();
        let base = line.version();
        let mut draft = line.fork(actor(2)).expect("fork");
        write(&mut draft, &agent(), &records[1], "notes", "drafted", AT_06);
        make(&mut draft, &id, AT_06);
        draft.transact(&agent(), |tx| tx.list_insert(&table, "records", 2, &id)).expect("insert");
        remove(&mut draft, &table, &records[0]);
        let changes = draft.export_changes(&base).expect("export");
        write(&mut line, &person(), &records[1], "title", "written", written);
        stamp(&mut line, &records[0], written);
        make(&mut line, &id, written);

        let first = line.merge_changes(&changes, &agent()).expect("the first time");
        assert!(!first.objects.is_empty());
        assert_eq!(get(&line, &records[1], "updatedAt"), written.max(AT_06));
        assert_eq!(get(&line, &id, "updatedAt"), written.max(AT_06));
        let held = (line.snapshot().expect("snapshot"), line.version(), line.undo_depth(UndoScope::Person), line.undo_depth(UndoScope::Agent));
        let second = line.merge_changes(&changes, &agent()).expect("the second time");
        assert!(second.objects.is_empty() && second.scope.is_none(), "{second:?}");
        let after = (line.snapshot().expect("snapshot"), line.version(), line.undo_depth(UndoScope::Person), line.undo_depth(UndoScope::Agent));
        assert_eq!(after, held);
    }
}

/// Ann and Bob, whose clock is slow, on one ordered log.
struct Session {
    ann: KdmState,
    bob: KdmState,
    replay: KdmState,
    seq: u64,
}

impl Session {
    fn new(line: &KdmState) -> Self {
        let editor = |id| {
            let mut state = line.fork(actor(id)).expect("fork");
            state.start_live(0).expect("live");
            state
        };
        Self { ann: editor(2), bob: editor(3), replay: line.fork(actor(4)).expect("fork"), seq: 0 }
    }

    /// The server agrees on what one editor wrote; both, and a replay of the log, then hold the same.
    fn submit(&mut self, from_ann: bool) {
        self.seq += 1;
        let (author, peer) = if from_ann { (&mut self.ann, &mut self.bob) } else { (&mut self.bob, &mut self.ann) };
        let batch = author.export_live().expect("export");
        author.accept_live(self.seq, &batch).expect("accept");
        peer.receive_live(self.seq, &batch).expect("receive");
        self.replay.import_changes(&batch).expect("replay");
    }

    fn assert_agreed(&self) {
        let replayed = self.replay.snapshot().expect("snapshot");
        assert_eq!(self.ann.snapshot().expect("snapshot"), replayed);
        assert_eq!(self.bob.snapshot().expect("snapshot"), replayed);
    }
}

#[test]
fn a_time_never_goes_back_while_two_people_edit_one_record() {
    // Bob writes before Ann's change reaches him, and after.
    for (bob_saw_it, clock) in [(false, BEHIND_06), (false, SLOW_06), (true, BEHIND_06), (true, SLOW_06)] {
        let Document { line, records, .. } = document();
        let record = &records[0];
        let mut session = Session::new(&line);
        write(&mut session.ann, &person(), record, "title", "Ann's", AT_05);
        if bob_saw_it {
            session.submit(true);
            write(&mut session.bob, &person(), record, "notes", "Bob's", clock);
        } else {
            write(&mut session.bob, &person(), record, "notes", "Bob's", clock);
            session.submit(true);
        }
        assert_eq!(get(&session.bob, record, "updatedAt"), AT_05, "Bob saw it: {bob_saw_it}, his clock says {clock}");
        session.submit(false);
        session.assert_agreed();
        assert_eq!(get(&session.ann, record, "updatedAt"), AT_05);

        write(&mut session.ann, &person(), record, "title", "Ann's again", AT_07);
        session.submit(true);
        assert_eq!(get(&session.bob, record, "updatedAt"), AT_07);

        // Bob takes his change back: the cell alone, and Ann's later time stays.
        assert!(session.bob.undo().expect("undo").is_done());
        assert_eq!((get(&session.bob, record, "notes"), get(&session.bob, record, "updatedAt")), (json!(""), json!(AT_07)));
        // The kit stamps the undo as a write of its own; Bob's clock is still behind.
        let times = Origin::system("times");
        session.bob.transact(&times, |tx| tx.stamp(record, "updatedAt", json!(SLOW_08)).map(|_| ())).expect("stamp");
        assert_eq!(get(&session.bob, record, "updatedAt"), AT_07);
        session.submit(false);
        session.assert_agreed();
        assert_eq!((get(&session.ann, record, "title"), get(&session.ann, record, "notes")), (json!("Ann's again"), json!("")));

        // Ann's undo gives back her own words, not the time before them; her redo likewise.
        assert!(session.ann.undo().expect("undo").is_done());
        assert_eq!((get(&session.ann, record, "title"), get(&session.ann, record, "updatedAt")), (json!("Ann's"), json!(AT_07)));
        session.ann.transact(&times, |tx| tx.stamp(record, "updatedAt", json!(AT_08)).map(|_| ())).expect("stamp");
        assert!(session.ann.redo().expect("redo").is_done());
        assert_eq!((get(&session.ann, record, "title"), get(&session.ann, record, "updatedAt")), (json!("Ann's again"), json!(AT_08)));
        session.submit(true);
        session.assert_agreed();
        assert_eq!(get(&session.bob, record, "updatedAt"), AT_08);
    }
}

#[test]
fn a_pending_undo_leaves_a_time_agreed_meanwhile() {
    let Document { line, records, .. } = document();
    let record = &records[0];
    let mut session = Session::new(&line);
    write(&mut session.bob, &person(), record, "notes", "Bob's", AT_06);
    session.submit(false);
    session.bob.undo().expect("undo");
    write(&mut session.ann, &person(), record, "title", "Ann's", AT_07);
    session.submit(true);
    session.submit(false);
    session.assert_agreed();
    assert_eq!((get(&session.ann, record, "notes"), get(&session.ann, record, "updatedAt")), (json!(""), json!(AT_07)));
}

/// Bob deletes a record and takes that back before Ann's change reaches him: he gives back the
/// record as she left it, her time and her words.
#[test]
fn a_pending_deletion_taken_back_keeps_what_another_editor_wrote_meanwhile() {
    for words in [false, true] {
        let Document { line, table, records } = document();
        let record = &records[0];
        let mut session = Session::new(&line);
        remove(&mut session.bob, &table, record);
        assert!(session.bob.undo().expect("undo").is_done());
        assert_eq!(get(&session.bob, record, "updatedAt"), MADE);
        let title = if words {
            write(&mut session.ann, &person(), record, "title", "Ann's", AT_07);
            "Ann's"
        } else {
            stamp(&mut session.ann, record, AT_07);
            "record 0"
        };
        session.submit(true);
        let is_anns = |state: &KdmState| {
            assert_eq!((get(state, record, "title"), get(state, record, "updatedAt")), (json!(title), json!(AT_07)));
            assert_eq!(state.list(&table, "records").expect("records"), records);
        };
        is_anns(&session.bob);
        // Another change of Ann's, while Bob's two are still pending.
        write(&mut session.ann, &person(), &records[1], "title", "more", AT_08);
        session.submit(true);
        is_anns(&session.bob);
        session.submit(false);
        session.assert_agreed();
        is_anns(&session.ann);

        // The deletion again, and back again, with Ann's words in it.
        assert!(session.bob.redo().expect("redo").is_done());
        assert!(!session.bob.exists(record));
        session.submit(false);
        assert!(session.bob.undo().expect("undo").is_done());
        is_anns(&session.bob);
        session.submit(false);
        session.assert_agreed();
    }
}

/// Bob's deletion, taken back before it is agreed, does not bring back a record Ann deleted.
#[test]
fn a_pending_deletion_taken_back_leaves_another_editors_deletion() {
    let Document { line, table, records } = document();
    let mut session = Session::new(&line);
    remove(&mut session.bob, &table, &records[0]);
    assert!(session.bob.undo().expect("undo").is_done());
    write(&mut session.bob, &person(), &records[1], "notes", "Bob's", AT_06);
    remove(&mut session.ann, &table, &records[0]);
    session.submit(true);
    assert!(!session.bob.exists(&records[0]));
    session.submit(false);
    session.assert_agreed();
    assert!(!session.ann.exists(&records[0]));
    assert_eq!(session.ann.list(&table, "records").expect("records"), [records[1].clone()]);
    assert_eq!(get(&session.ann, &records[1], "notes"), "Bob's");
}

/// Two editors make one record at two times: the later one stays for both.
#[test]
fn a_record_two_editors_made_has_the_later_time() {
    let id = ObjectId::from_string("row-9");
    for (ann, bob, stays) in [(AT_05, AT_07, AT_07), (AT_07, AT_05, AT_07), ("unknown", AT_05, AT_05), (AT_05, "unknown", AT_05)] {
        let Document { line, records, .. } = document();
        let mut session = Session::new(&line);
        make(&mut session.ann, &id, ann);
        make(&mut session.bob, &id, bob);
        write(&mut session.bob, &person(), &records[1], "notes", "Bob's", AT_06);
        session.submit(true);
        assert_eq!(get(&session.bob, &id, "updatedAt"), stays, "Ann made it at {ann}, Bob at {bob}");
        session.submit(false);
        session.assert_agreed();
        assert_eq!(get(&session.ann, &id, "updatedAt"), stays);
    }
}

/// A record with a word where its time belongs: once it has a time, no undo and no write that waits
/// brings the word back. A value that never had an order is undone as any other.
#[test]
fn a_value_that_is_no_time_does_not_come_back_over_a_time() {
    let Document { mut line, records, .. } = document();
    let record = &records[0];
    line.transact(&person(), |tx| {
        tx.set(record, "updatedAt", json!("unknown"))?;
        tx.set(record, "editor", json!({ "name": "first" }))
    })
    .expect("before");
    let mut session = Session::new(&line);
    write(&mut session.ann, &person(), record, "title", "Ann's", AT_05);
    session.submit(true);
    write(&mut session.bob, &person(), record, "notes", "Bob's", AT_07);
    session.submit(false);
    // Ann saw the word before she wrote her time.
    assert!(session.ann.undo().expect("undo").is_done());
    assert_eq!((get(&session.ann, record, "title"), get(&session.ann, record, "updatedAt")), (json!("record 0"), json!(AT_07)));
    session.submit(true);
    // A word written past `stamp`, over a time that is agreed before it.
    session.bob.transact(&person(), |tx| tx.set(record, "updatedAt", json!("unknown"))).expect("a word");
    write(&mut session.bob, &person(), &records[1], "notes", "Bob's", AT_07);
    stamp(&mut session.ann, record, AT_08);
    session.submit(true);
    assert_eq!(get(&session.bob, record, "updatedAt"), AT_08);
    session.submit(false);
    session.assert_agreed();

    session.ann.transact(&person(), |tx| tx.set(record, "editor", json!({ "name": "Ann" }))).expect("editor");
    session.submit(true);
    assert!(session.ann.undo().expect("undo").is_done());
    assert_eq!(get(&session.ann, record, "editor"), json!({ "name": "first" }));
    session.submit(true);
    session.assert_agreed();
}

#[test]
fn a_stamp_is_written_unless_the_object_holds_a_later_one() {
    let Document { mut line, records, .. } = document();
    let record = &records[0];
    let mut stamp = |field: &str, value: Value| line.transact(&person(), |tx| tx.stamp(record, field, value));
    assert!(stamp("updatedAt", json!(AT_05)).expect("a later time"));
    assert!(!stamp("updatedAt", json!(AT_05)).expect("the same time"));
    assert!(!stamp("updatedAt", json!(SLOW_06)).expect("an earlier time"));
    assert!(!stamp("updatedAt", Value::Null).expect("no time"));
    assert!(!stamp("updatedAt", json!("unknown")).expect("a word that is no time"));
    assert!(stamp("editor", json!({ "name": "one" })).expect("a value with no order"));
    assert!(stamp("editor", json!({ "name": "two" })).expect("another"));
    assert!(matches!(stamp("title", json!("words")), Err(KdmError::InvalidValue { field, .. }) if field == "title"));
    assert_eq!((get(&line, record, "updatedAt"), get(&line, record, "editor")), (json!(AT_05), json!({ "name": "two" })));
}
