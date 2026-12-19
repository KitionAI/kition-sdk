//! `take_file` and `write_state`: a file's state written over the KDM state a host stored for the
//! same document, keyed by object id (kition-sdk data model 7.3). A file holds no history, so it is
//! always taken in by its state: the stored KDM state keeps its own history.

use std::sync::Arc;

use kition_kit::kdm::{ActorId, DocId, KdmError, KdmState, ObjectId, Origin, OriginKind, Schema};
use kition_kit::session::{KitError, keep_comments, state, take_file, take_file_keeping_comments};
use serde_json::{Map, Value, json};

const SCHEMA: &str = r#"{
  "kdm": 1, "kit": "kit.state", "schemaVersion": 1, "root": "Doc",
  "types": {
    "Doc": { "fields": {
      "title": { "kind": "string" },
      "items": { "kind": "list", "of": "Item" },
      "outline": { "kind": "tree", "of": "Item" },
      "cells": { "kind": "map" },
      "lead": { "kind": "ref", "of": "Item", "optional": true }
    } },
    "Item": { "fields": {
      "name": { "kind": "string" },
      "body": { "kind": "text", "marks": { "bold": { "expand": "after" } } },
      "size": { "kind": "number", "optional": true }
    } }
  }
}"#;

fn schema() -> Arc<Schema> {
    Arc::new(Schema::parse(SCHEMA).unwrap())
}

fn actor(n: u64) -> ActorId {
    ActorId::from_u64(n).unwrap()
}

fn person() -> Origin {
    Origin::person("user:test")
}

fn fields(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn doc() -> ObjectId {
    ObjectId::from_string("doc")
}

/// A document with three items in its list and its outline (`b` under `a`), a marked body, two
/// cells and a lead.
fn made() -> (KdmState, Vec<ObjectId>) {
    let mut kdm_state = KdmState::create(schema(), DocId::new(), actor(1)).unwrap();
    let items = kdm_state
        .transact(&person(), |tx| {
            tx.create_with_id("Doc", &doc(), fields(json!({ "title": "First" })))?;
            let mut items = Vec::new();
            for (index, name) in ["a", "b", "c"].into_iter().enumerate() {
                let item = tx.create("Item", fields(json!({ "name": name })))?;
                tx.list_insert(&doc(), "items", index, &item)?;
                tx.text_insert(&item, "body", 0, &format!("body of {name}"))?;
                items.push(item);
            }
            tx.text_mark(&items[0], "body", 0, 4, "bold", json!(true))?;
            let a = tx.tree_create(&doc(), "outline", None, &items[0])?;
            tx.tree_create(&doc(), "outline", Some(&a), &items[1])?;
            tx.tree_create(&doc(), "outline", None, &items[2])?;
            tx.map_set(&doc(), "cells", "A1", json!(1))?;
            tx.map_set(&doc(), "cells", "B2", json!("two"))?;
            tx.set(&doc(), "lead", json!(items[0].to_string()))?;
            Ok(items)
        })
        .unwrap();
    (kdm_state, items)
}

/// Edits of every kind: a new item (in the list, under `c` in the outline, with a marked body), `b`
/// deleted, `c` moved to the front of the list and made a root before `a`, `a`'s body retyped
/// and its bold moved, a cell removed and one added, the lead changed and the title retitled.
fn edit_everything(kdm_state: &mut KdmState, items: &[ObjectId]) -> ObjectId {
    let (a, b, c) = (&items[0], &items[1], &items[2]);
    kdm_state
        .transact(&person(), |tx| {
            let d = tx.create("Item", fields(json!({ "name": "d", "size": 4 })))?;
            tx.list_insert(&doc(), "items", 3, &d)?;
            tx.text_insert(&d, "body", 0, "new body")?;
            tx.text_mark(&d, "body", 4, 8, "bold", json!(true))?;
            let tree = tx.tree(&doc(), "outline")?;
            let node = |object: &ObjectId| tree.iter().find(|entry| &entry.object == object).map(|entry| entry.node.clone()).unwrap();
            tx.tree_create(&doc(), "outline", Some(&node(c)), &d)?;
            let at = tx.list_items(&doc(), "items")?.iter().position(|item| item == b).unwrap();
            tx.list_remove(&doc(), "items", at)?;
            tx.tree_move(&doc(), "outline", &node(b), None)?;
            tx.delete(b)?;
            let at = tx.list_items(&doc(), "items")?.iter().position(|item| item == c).unwrap();
            tx.list_move(&doc(), "items", at, 0)?;
            tx.tree_move(&doc(), "outline", &node(a), None)?;
            tx.text_insert(a, "body", 0, "new ")?;
            tx.text_unmark(a, "body", 4, 8, "bold")?;
            tx.text_mark(a, "body", 0, 3, "bold", json!(true))?;
            tx.map_delete(&doc(), "cells", "A1")?;
            tx.map_set(&doc(), "cells", "C3", json!([3]))?;
            tx.set(&doc(), "lead", json!(c.to_string()))?;
            tx.set(&doc(), "title", json!("Second"))?;
            Ok(d)
        })
        .unwrap()
}

#[test]
fn a_file_saved_from_changes_the_store_lacks_is_written_over_it_by_object_id() {
    let (mut source, items) = made();
    // The store kept the document before the edits; the file was saved after them elsewhere.
    let mut ours = KdmState::load(schema(), &source.snapshot().unwrap(), actor(2)).unwrap();
    let d = edit_everything(&mut source, &items);
    let file = KdmState::load(schema(), &source.content_snapshot().unwrap(), actor(3)).unwrap();
    let before = ours.version();
    assert!(take_file(&mut ours, &file).unwrap());
    assert_eq!(state(&ours).unwrap(), state(&file).unwrap());
    assert_eq!(ours.get(&doc(), "lead").unwrap(), json!(items[2].to_string()));
    assert!(ours.exists(&d) && !ours.exists(&items[1]));
    let outline: Vec<(ObjectId, Option<ObjectId>)> = {
        let tree = ours.tree(&doc(), "outline").unwrap();
        tree.iter()
            .map(|entry| {
                (entry.object.clone(), entry.parent.as_ref().and_then(|parent| tree.iter().find(|e| &e.node == parent)).map(|e| e.object.clone()))
            })
            .collect()
    };
    assert_eq!(outline, vec![(items[2].clone(), None), (d.clone(), Some(items[2].clone())), (items[0].clone(), None)]);
    // One system transaction labelled import, which is no undo step.
    let changes: Value = serde_json::from_slice(&ours.export_changes(&before).unwrap()).unwrap();
    let origins: Vec<Option<Origin>> =
        changes["changes"].as_array().unwrap().iter().map(|change| Origin::decode(&change["origin"].to_string())).collect();
    assert_eq!(origins, vec![Some(Origin::system("import"))], "{changes}");
    assert!(origins.iter().flatten().all(|origin| origin.kind == OriginKind::System));
    assert!(ours.version().includes(&before));
    assert!(!ours.can_undo());
    // A state that already agrees writes nothing.
    let version = ours.version();
    let again = KdmState::load(schema(), &file.snapshot().unwrap(), actor(4)).unwrap();
    assert!(!take_file(&mut ours, &again).unwrap());
    assert_eq!(ours.version(), version);
}

/// The nodes of `outline` in a canonical state, as `(object, parent object)`, dead ones included.
fn outline_nodes(state: &kition_kit::session::State) -> Vec<(String, Option<String>)> {
    fn walk(nodes: &Value, parent: Option<&str>, out: &mut Vec<(String, Option<String>)>) {
        for node in nodes.as_array().into_iter().flatten() {
            let object = node["object"].as_str().unwrap().to_owned();
            out.push((object.clone(), parent.map(str::to_owned)));
            walk(&node["children"], Some(&object), out);
        }
    }
    let mut out = Vec::new();
    walk(&state["doc"]["outline"], None, &mut out);
    out
}

/// A deleted item's node leaves the tree with it, and the file's state names no node for it.
/// Written over a store, the state adds no node for the deleted item (kition-layout's file taken
/// in by state).
#[test]
fn a_file_taken_in_by_state_adds_no_node_for_a_deleted_item() {
    let (mut source, items) = made();
    source.transact(&person(), |tx| tx.delete(&items[1])).unwrap();
    // The store kept the document after the delete; the file was saved after one more edit,
    // which changes the outline too (a new root item), so the outline is written.
    let mut ours = KdmState::load(schema(), &source.snapshot().unwrap(), actor(2)).unwrap();
    source
        .transact(&person(), |tx| {
            let e = tx.create("Item", fields(json!({ "name": "e" })))?;
            tx.tree_create(&doc(), "outline", None, &e)?;
            tx.set(&doc(), "title", json!("Second"))
        })
        .unwrap();
    let file = KdmState::load(schema(), &source.content_snapshot().unwrap(), actor(3)).unwrap();
    let dead = items[1].to_string();
    assert!(!outline_nodes(&state(&file).unwrap()).iter().any(|(object, _)| *object == dead), "the file's outline names no deleted item");
    assert!(take_file(&mut ours, &file).unwrap());
    assert_eq!(state(&ours).unwrap(), state(&file).unwrap());
    assert_eq!(outline_nodes(&state(&ours).unwrap()).iter().filter(|(object, _)| *object == dead).count(), 0, "no node for the deleted item");
    assert!(!ours.exists(&items[1]));
}

#[test]
fn a_file_edited_after_the_save_the_store_holds_is_taken_in_by_its_state() {
    let (source, items) = made();
    let content = source.content_snapshot().unwrap();
    // The store has the saved state; the file was opened, edited and saved again.
    let mut ours = KdmState::load(schema(), &source.snapshot().unwrap(), actor(2)).unwrap();
    let mut file = KdmState::load(schema(), &content, actor(3)).unwrap();
    file.transact(&person(), |tx| tx.set(&items[0], "name", json!("renamed"))).unwrap();
    let before = ours.version();
    assert!(take_file(&mut ours, &file).unwrap());
    assert_eq!(state(&ours).unwrap(), state(&file).unwrap());
    assert!(ours.version().includes(&before), "the store's history goes on");
    assert_eq!(ours.get(&items[0], "name").unwrap(), json!("renamed"));
    // Nothing more to take.
    assert!(!take_file(&mut ours, &file).unwrap());
}

#[test]
fn a_file_of_another_document_is_refused() {
    let (mut ours, _) = made();
    let (other, _) = made();
    let refused = take_file(&mut ours, &other).unwrap_err();
    assert!(matches!(refused, KitError::Kdm(KdmError::WrongDocument { .. })), "{refused:?}");
}

const LINKED: &str = r#"{
  "kdm": 1, "kit": "kit.linked", "schemaVersion": 1, "root": "Doc",
  "types": {
    "Doc": { "fields": { "title": { "kind": "string" }, "links": { "kind": "list", "of": "Link" } } },
    "Node": { "fields": { "name": { "kind": "string" }, "peer": { "kind": "ref", "of": "Node" } } },
    "Link": { "fields": { "from": { "kind": "ref", "of": "Node" }, "to": { "kind": "ref", "of": "Node" } } }
  }
}"#;

/// Objects whose schema has required refs are taken in by state: each is made with its refs, two
/// nodes that name each other included, and a link made before or after the nodes it joins
/// (kition-table's `Link`, whose ends had to be optional for this).
#[test]
fn a_file_taken_in_by_state_makes_objects_with_required_refs() {
    let schema = Arc::new(Schema::parse(LINKED).unwrap());
    let mut source = KdmState::create(Arc::clone(&schema), DocId::new(), actor(1)).unwrap();
    source.transact(&person(), |tx| tx.create_with_id("Doc", &doc(), fields(json!({ "title": "First" }))).map(drop)).unwrap();
    let mut ours = KdmState::load(Arc::clone(&schema), &source.snapshot().unwrap(), actor(2)).unwrap();
    // Ids ordered so that, by id, a link comes before the nodes it joins and `a` before `b`.
    let (a, b, link) = (ObjectId::from_string("n-a"), ObjectId::from_string("n-b"), ObjectId::from_string("l-1"));
    source
        .transact(&person(), |tx| {
            tx.create_with_id("Node", &a, fields(json!({ "name": "a", "peer": "n-b" })))?;
            tx.create_with_id("Node", &b, fields(json!({ "name": "b", "peer": "n-a" })))?;
            tx.create_with_id("Link", &link, fields(json!({ "from": "n-a", "to": "n-b" })))?;
            tx.list_insert(&doc(), "links", 0, &link)?;
            tx.set(&doc(), "title", json!("Second"))
        })
        .unwrap();
    let file = KdmState::load(Arc::clone(&schema), &source.content_snapshot().unwrap(), actor(3)).unwrap();
    assert!(take_file(&mut ours, &file).unwrap());
    assert_eq!(state(&ours).unwrap(), state(&file).unwrap());
    assert_eq!(ours.get(&a, "peer").unwrap(), json!("n-b"));
    assert_eq!(ours.get(&b, "peer").unwrap(), json!("n-a"));
    assert_eq!(ours.get(&link, "to").unwrap(), json!("n-b"));
}

const COMMENTED: &str = r#"{
  "kdm": 1, "kit": "kit.commented", "schemaVersion": 1, "root": "Doc",
  "types": {
    "Doc": { "fields": { "title": { "kind": "string" } } },
    "CommentThread": { "fields": { "anchor": { "kind": "json" }, "resolved": { "kind": "boolean", "optional": true }, "comments": { "kind": "list", "of": "Comment" } } },
    "Comment": { "fields": { "author": { "kind": "string" }, "body": { "kind": "text" } } }
  }
}"#;

/// A thread on `Doc` with one comment by `author`.
fn comment_on(kdm_state: &mut KdmState, author: &str, body: &str) -> (ObjectId, ObjectId) {
    kdm_state
        .transact(&Origin::person(author), |tx| {
            let thread = tx.create("CommentThread", fields(json!({ "anchor": { "ids": ["doc"] } })))?;
            let comment = tx.create("Comment", fields(json!({ "author": author })))?;
            tx.text_insert(&comment, "body", 0, body)?;
            tx.list_insert(&thread, "comments", 0, &comment)?;
            Ok((thread, comment))
        })
        .unwrap()
}

/// A commenter's comments live in the stored KDM state alone (Kit UI protocol UI-R7: a read-only
/// document's file is never written; regressions/issue-commenter-comments-reopened). Reopened with
/// a file whose format has no place for comments (Markdown, HTML, DXF), or with a file unchanged
/// since the KDM state was stored (the frame's `fileUnchanged`), they stay, while the rest of the
/// document is the file's; the file's changes still come in. A file of a format that holds its
/// comments (`.docx`) and changed since is taken whole: [`take_file`] deletes them.
#[test]
fn the_stored_comments_survive_a_file_that_lacks_them() {
    let schema = Arc::new(Schema::parse(COMMENTED).unwrap());
    let mut source = KdmState::create(Arc::clone(&schema), DocId::new(), actor(1)).unwrap();
    source.transact(&person(), |tx| tx.create_with_id("Doc", &doc(), fields(json!({ "title": "First" }))).map(drop)).unwrap();
    // The file as the commenter read it; the commenter's comment went to the stored KDM state only.
    let file = KdmState::load(Arc::clone(&schema), &source.content_snapshot().unwrap(), actor(3)).unwrap();
    let mut stored = KdmState::load(Arc::clone(&schema), &source.snapshot().unwrap(), actor(2)).unwrap();
    let (thread, comment) = comment_on(&mut stored, "person:ann", "Is this right?");
    let snapshot = stored.snapshot().unwrap();

    let mut ours = KdmState::load(Arc::clone(&schema), &snapshot, actor(4)).unwrap();
    assert!(!take_file_keeping_comments(&mut ours, &file).unwrap(), "only the comments differ: nothing to take");
    assert!(ours.exists(&thread) && ours.exists(&comment));
    assert_eq!(ours.list(&thread, "comments").unwrap(), vec![comment.clone()]);

    // The file changed outside since: its change comes in, the comment stays.
    source.transact(&person(), |tx| tx.set(&doc(), "title", json!("Second"))).unwrap();
    let changed = KdmState::load(Arc::clone(&schema), &source.content_snapshot().unwrap(), actor(5)).unwrap();
    let mut ours = KdmState::load(Arc::clone(&schema), &snapshot, actor(6)).unwrap();
    assert!(take_file_keeping_comments(&mut ours, &changed).unwrap());
    assert_eq!(ours.get(&doc(), "title").unwrap(), json!("Second"));
    assert!(ours.exists(&thread) && ours.exists(&comment));
    let read = state(&ours).unwrap();
    let mut want = state(&changed).unwrap();
    want.insert(thread.to_string(), read[thread.as_str()].clone());
    want.insert(comment.to_string(), read[comment.as_str()].clone());
    assert_eq!(read, want, "the file's state and the stored comments");

    // A format that holds its comments: the file wins, the comment the file lacks goes.
    let mut ours = KdmState::load(Arc::clone(&schema), &snapshot, actor(7)).unwrap();
    assert!(take_file(&mut ours, &changed).unwrap());
    assert!(!ours.exists(&thread) && !ours.exists(&comment));
    assert_eq!(state(&ours).unwrap(), state(&changed).unwrap());
}

/// [`keep_comments`] for a kit that writes a file's state over its store itself: the stored
/// comment objects replace whatever comment objects the file's state has.
#[test]
fn keep_comments_puts_the_stored_comment_objects_into_a_files_state() {
    let schema = Arc::new(Schema::parse(COMMENTED).unwrap());
    let mut source = KdmState::create(Arc::clone(&schema), DocId::new(), actor(1)).unwrap();
    source.transact(&person(), |tx| tx.create_with_id("Doc", &doc(), fields(json!({ "title": "First" }))).map(drop)).unwrap();
    let file = state(&source).unwrap();
    let mut other = KdmState::load(Arc::clone(&schema), &source.snapshot().unwrap(), actor(2)).unwrap();
    comment_on(&mut source, "person:ann", "Kept");
    let stored = state(&source).unwrap();
    let mut after = file.clone();
    keep_comments(&stored, &mut after);
    assert_eq!(after, stored);
    // A comment object only the file has is not kept: the store's comments are the comments.
    comment_on(&mut other, "person:bob", "Only in the file");
    let mut after = state(&other).unwrap();
    keep_comments(&stored, &mut after);
    assert_eq!(after, stored);
}
