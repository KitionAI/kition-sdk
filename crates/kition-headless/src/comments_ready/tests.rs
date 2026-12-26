//! [`check`] on a kit with the shared comment commands whose files keep no comments: the host's part
//! beside the file does.
#![allow(clippy::unwrap_used, clippy::indexing_slicing)]

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use kition_kit::KitCommand;
use kition_kit::comments::{self, Anchors};
use kition_kit::kdm::comment::{COMMENT_THREAD_TOOL_ID_JSON, COMMENT_THREAD_TYPE_JSON, COMMENT_TOOL_ID_JSON, COMMENT_TYPE_JSON, CommentAnchor};
use kition_kit::kdm::{ActorId, DocId, KdmState, ObjectId, Origin as By, Schema, Tx, UndoScope};
use kition_kit::session::{BlobSink, BlobSource, Damage, KitError, KitModel, KitSession, KitSessionDocument, MemoryBlobs};

use super::*;
use crate::KitInfo;
use crate::test_support::lent_turn;

const MANIFEST: &str = r#"{ "khp": "1.0", "id": "kit.shopping", "name": "Shopping", "version": "0.0.0",
    "formats": [{ "id": "shopping", "extensions": ["shopping"], "role": "edit" }],
    "collaboration": { "comments": { "home": [".shopping"] } },
    "agent": { "prefix": "shopping" }, "headless": { "executable": "kit-shopping", "protocol": "kition-kit/1" } }"#;

/// Anchors on the items of the list, by id.
struct Items;

impl Anchors for Items {
    fn schema(&self) -> Value {
        json!({ "type": "object", "x-khp-type": "kdm.CommentAnchor", "properties": { "ids": { "type": "array", "items": { "type": "string" }, "required": true } } })
    }

    fn notation(&self) -> String {
        "{ ids: [item id] }".to_owned()
    }

    fn check(&self, tx: &Tx<'_>, value: &Value) -> kition_kit::session::Result<CommentAnchor> {
        let ids: Vec<String> = value["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        if ids.is_empty() || !ids.iter().all(|id| tx.exists(&ObjectId::from_string(id.clone()))) {
            return Err(KitError::new(format!("invalid-params: `anchor` is {}", self.notation())));
        }
        Ok(CommentAnchor { ids, ..CommentAnchor::default() })
    }
}

/// A shopping list: an item a line, its words its id.
struct Shopping;

impl KitModel for Shopping {
    fn schema() -> Arc<Schema> {
        let typed = |def: &str, tool: &str| {
            let mut def = serde_json::from_str::<Value>(def).unwrap();
            def["toolId"] = serde_json::from_str(tool).unwrap();
            def
        };
        let schema = json!({ "kdm": 1, "kit": "kit.shopping", "schemaVersion": 1, "root": "List", "types": {
            "List": { "fields": { "title": { "kind": "string" } } },
            "Item": { "fields": { "title": { "kind": "string" } } },
            "CommentThread": typed(COMMENT_THREAD_TYPE_JSON, COMMENT_THREAD_TOOL_ID_JSON),
            "Comment": typed(COMMENT_TYPE_JSON, COMMENT_TOOL_ID_JSON)
        } });
        Arc::new(Schema::parse(&schema.to_string()).unwrap())
    }

    fn load(_kdm_state: &KdmState, _blobs: &dyn BlobSource) -> Result<Self, KitError> {
        Ok(Shopping)
    }

    fn apply(&mut self, _kdm_state: &KdmState, _changed: &BTreeSet<ObjectId>, _blobs: &dyn BlobSource) -> Result<Damage, KitError> {
        Ok(Damage::Full)
    }

    fn validate(_tx: &mut Tx<'_>, _changed: &BTreeSet<ObjectId>) -> Result<bool, KitError> {
        Ok(false)
    }

    fn import(_name: &str, bytes: &[u8], _blobs: &mut dyn BlobSink, actor: ActorId) -> Result<KdmState, KitError> {
        let text = String::from_utf8_lossy(bytes).into_owned();
        let (kdm_state, ()) = KdmState::create_with(Self::schema(), DocId::new(), actor, &By::system("import"), |tx| {
            tx.create("List", Map::new())?;
            for item in text.lines() {
                tx.create_with_id("Item", &ObjectId::from_string(item), Map::new())?;
            }
            Ok(())
        })?;
        Ok(kdm_state)
    }

    fn export(&self, kdm_state: &KdmState, _name: &str, _blobs: &dyn BlobSource) -> Result<Vec<u8>, KitError> {
        let items: Vec<String> = kdm_state.objects_of_type("Item").iter().map(|item| format!("{}\n", item.as_str())).collect();
        Ok(items.concat().into_bytes())
    }
}

struct ShoppingDocument {
    session: KitSession<Shopping>,
    saved: u64,
    edits: u64,
}

impl KitDocument for ShoppingDocument {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        let session = KitSession::import(name, bytes, Box::new(MemoryBlobs::default()), ActorId::random())?;
        Ok(Self { session, saved: 0, edits: 0 })
    }
    fn create(name: &str, _width: u32, _height: u32) -> Result<Self, String> {
        Self::open(name, b"")
    }
    fn width(&self) -> u32 {
        1
    }
    fn height(&self) -> u32 {
        1
    }
    fn revision(&self) -> u64 {
        self.edits
    }
    fn dirty(&self) -> bool {
        self.edits != self.saved
    }
    fn render(&self, _x: f64, _y: f64, _scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn render_area(&self, _x0: i32, _y0: i32, _x1: i32, _y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        self.execute_as(command, params, &By::person(crate::HOST_PERSON))
    }
    fn inspect(&self) -> Result<Value, String> {
        Ok(json!({}))
    }
    fn commands(&self) -> Vec<KitCommand> {
        let command = |id: &str, schema: Value| KitCommand {
            id: id.into(),
            title: id.into(),
            schema: Some(schema),
            mutates: true,
            enabled: true,
            ..Default::default()
        };
        let mut commands = comments::commands(&Items);
        commands.push(command("item.delete", json!({ "id": { "type": "string", "required": true } })));
        commands.push(command("edit.undo", json!({})));
        commands
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        Ok(self.session.export(name.unwrap_or("a.shopping"))?)
    }
    fn mark_saved(&mut self) {
        self.saved = self.edits;
    }
}

impl KitSessionDocument for ShoppingDocument {
    type Model = Shopping;

    fn session(&self) -> &KitSession<Shopping> {
        &self.session
    }

    fn session_mut(&mut self) -> &mut KitSession<Shopping> {
        &mut self.session
    }

    fn execute_as(&mut self, command: &str, params: Value, origin: &By) -> Result<Value, String> {
        if command == "comment.list" {
            let mut listed = comments::list(self.session.kdm_state(), &params).map_err(|error| error.to_string())?;
            for thread in listed["threads"].as_array_mut().into_iter().flatten() {
                let item = ObjectId::from_string(thread["anchor"]["ids"][0].as_str().unwrap_or_default());
                if !self.session.kdm_state().exists(&item) {
                    thread["orphaned"] = json!(true);
                }
            }
            return Ok(listed);
        }
        self.edits += 1;
        if command == "edit.undo" {
            let scope = UndoScope::of(origin.kind).unwrap_or(UndoScope::Person);
            return self.session.undo_in(scope).map(|_| json!({})).map_err(|error| error.to_string());
        }
        if command == "item.delete" {
            let item = ObjectId::from_string(params["id"].as_str().unwrap_or_default());
            let (value, _) = self.session.execute(origin, |_, tx| Ok(tx.delete(&item).map(|()| json!({}))?))?;
            return Ok(value);
        }
        let caller = self.session.comment_caller(origin);
        let (value, _) = self.session.execute(origin, |_, tx| comments::write(tx, command, &params, &caller, &Items))?;
        Ok(value)
    }
}

fn shopping() -> Comments<ShoppingDocument> {
    Comments {
        file: "basic.shopping",
        places: |run| {
            // The commands of the kit are at hand, to make what a comment goes on.
            assert!(run("comment.list", json!({})).is_ok());
            Ok(CommentPlaces {
                anchor: json!({ "ids": ["milk"] }),
                elsewhere: json!({ "ids": ["bread"] }),
                editor: None,
                orphan: Orphan::After(vec![("item.delete".into(), json!({ "id": "milk" }))]),
            })
        },
        role: |doc, role| doc.session_mut().set_comment_role(role),
        undoes: true,
    }
}

/// A repository with the one file of `conformance/`.
fn repository(name: &str) -> PathBuf {
    let repo = std::env::temp_dir().join(format!("kition-comments-ready-{name}-{}", std::process::id()));
    std::fs::create_dir_all(repo.join("conformance")).unwrap();
    std::fs::write(repo.join("conformance/basic.shopping"), "milk\nbread\n").unwrap();
    repo
}

/// The shared comment commands keep the contract as an agent reaches them: through the gate, saved
/// into a file with no place for comments, whose host keeps them beside it.
#[test]
fn a_kit_with_the_shared_commands_keeps_the_contract_headless() {
    let _turn = lent_turn();
    let repo = repository("kept");
    let kit = || Headless::<ShoppingDocument>::with_session_model(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    check(MANIFEST, &repo, kit, shopping()).unwrap_or_else(|failures| panic!("{failures:#?}"));
    let _ = std::fs::remove_dir_all(repo);
}

/// A kit that keeps comment commands for the person, and one whose comments nobody keeps beside the
/// file, are told so.
#[test]
fn a_closed_command_and_comments_lost_on_a_save_are_failures() {
    let _turn = lent_turn();
    let repo = repository("lost");
    let closed = MANIFEST.replace(
        r#""agent": { "prefix": "shopping" }"#,
        r#""agent": { "prefix": "shopping", "editorOnly": { "comment.delete": "nothing", "comment.move": "nothing" } }"#,
    );
    let kit = || Headless::<ShoppingDocument>::with_session_model(KitInfo::from_manifest(&closed, &[], &[]).unwrap());
    let failures = check(&closed, &repo, kit, shopping()).unwrap_err();
    for id in ["comment.delete", "comment.move"] {
        assert!(failures.iter().any(|failure| failure.starts_with(&format!("offered: an agent is not offered {id}"))), "{failures:#?}");
    }
    assert!(!failures.iter().any(|failure| failure.contains("not offered comment.add")), "{failures:#?}");

    // A kit that serves no document data: the file has no place for its comments.
    let kit = || Headless::<ShoppingDocument>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    let failures = check(MANIFEST, &repo, kit, shopping()).unwrap_err();
    assert!(failures.iter().any(|failure| failure.starts_with("reopen: the thread")), "{failures:#?}");
    let _ = std::fs::remove_dir_all(repo);
}
