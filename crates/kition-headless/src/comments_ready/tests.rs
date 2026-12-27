//! [`check`] on a kit with the shared comment commands whose files keep no comments: the host's part
//! beside the file does.
#![allow(clippy::unwrap_used, clippy::indexing_slicing)]

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use kition_kit::comments::{self, Anchors};
use kition_kit::kdm::comment::{COMMENT_THREAD_TOOL_ID_JSON, COMMENT_THREAD_TYPE_JSON, COMMENT_TOOL_ID_JSON, COMMENT_TYPE_JSON, CommentAnchor};
use kition_kit::kdm::tick::Tick;
use kition_kit::kdm::{ActorId, DocId, KdmState, ObjectId, Origin as By, Schema, Tx, UndoScope};
use kition_kit::session::{BlobSink, BlobSource, Damage, KitError, KitModel, KitSession, KitSessionDocument, MemoryBlobs};
use kition_kit::{CallContext, KitCommand};

use super::*;
use crate::KitInfo;
use crate::test_support::lent_turn;

const MANIFEST: &str = r#"{ "khp": "1.0", "id": "kit.shopping", "name": "Shopping", "version": "0.0.0",
    "formats": [{ "id": "shopping", "extensions": ["shopping"], "role": "edit" }],
    "collaboration": { "comments": { "home": [".shopping"] } },
    "agent": { "prefix": "shopping" }, "headless": { "executable": "kit-shopping", "protocol": "kition-kit/1" } }"#;

/// Anchors on the items of the list, by id, and at a time the item is bought.
struct Items;

impl Anchors for Items {
    fn schema(&self) -> Value {
        json!({ "type": "object", "x-khp-type": "kdm.CommentAnchor", "properties": {
            "ids": { "type": "array", "items": { "type": "string" }, "required": true },
            "time": { "type": "integer", "unit": "tick" }
        } })
    }

    fn notation(&self) -> String {
        "{ ids: [item id], time?: number }".to_owned()
    }

    fn check(&self, tx: &Tx<'_>, value: &Value) -> kition_kit::session::Result<CommentAnchor> {
        let ids: Vec<String> = value["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        if ids.is_empty() || !ids.iter().all(|id| tx.exists(&ObjectId::from_string(id.clone()))) {
            return Err(KitError::new(format!("invalid-params: `anchor` is {}", self.notation())));
        }
        Ok(CommentAnchor { ids, time: value["time"].as_i64(), ..CommentAnchor::default() })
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
            "List": { "fields": {} },
            "Item": { "fields": {} },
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
    selected: Vec<Value>,
    saved: u64,
    edits: u64,
}

impl KitDocument for ShoppingDocument {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        let session = KitSession::import(name, bytes, Box::new(MemoryBlobs::default()), ActorId::random())?;
        Ok(Self { session, selected: Vec::new(), saved: 0, edits: 0 })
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
    fn editor_state(&self) -> Value {
        json!({ "selected": self.selected })
    }
    fn restore_editor_state(&mut self, saved: &Value) -> Result<(), String> {
        self.selected = saved["selected"].as_array().cloned().unwrap_or_default();
        Ok(())
    }
    fn set_context(&mut self, context: &CallContext) -> Result<(), String> {
        self.select(&context.on)
    }
}

impl ShoppingDocument {
    fn select(&mut self, items: &[Value]) -> Result<(), String> {
        let there = |item: &Value| item.as_str().is_some_and(|item| self.session.kdm_state().exists(&ObjectId::from_string(item)));
        if !items.iter().all(there) {
            return Err(format!("not-found: no such item in {}", json!(items)));
        }
        self.selected = items.to_vec();
        Ok(())
    }

    /// Runs a command that writes.
    fn write(&mut self, command: &str, params: &Value, origin: &By) -> Result<Value, String> {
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
        let (value, _) = self.session.execute(origin, |_, tx| comments::write(tx, command, params, &caller, &Items))?;
        Ok(value)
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
        let value = self.write(command, &params, origin)?;
        // A command that was refused changed nothing.
        self.edits += 1;
        Ok(value)
    }
}

/// The item at a time an agent writes and reads in seconds, and the kit's editor in ticks.
fn at(item: &str, seconds: f64) -> CommentPlace {
    let ticks = Tick::from_seconds(seconds).unwrap().ticks();
    CommentPlace { editor: Some(json!({ "ids": [item], "time": ticks })), ..CommentPlace::new(json!({ "ids": [item], "time": seconds })) }
}

fn shopping() -> Comments<ShoppingDocument> {
    Comments {
        file: "basic.shopping",
        places: |run| {
            // The commands of the kit are at hand, to make what a comment goes on.
            assert!(run("comment.list", json!({})).is_ok());
            Ok(CommentPlaces {
                anchor: at("milk", 1.5),
                elsewhere: at("bread", 0.25),
                orphan: Orphan::After(vec![("item.delete".into(), json!({ "id": "milk" }))]),
            })
        },
        select: Selection::Ids,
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

/// How the person selects is the kit's to say, and it is seen to select: a way that selects nothing, one
/// that fails, and one that is not said are failures; a kit without a selection says why.
#[test]
fn a_selection_that_selects_nothing_is_a_failure() {
    let _turn = lent_turn();
    let repo = repository("selection");
    let kit = || Headless::<ShoppingDocument>::with_session_model(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    let checked = |select| check(MANIFEST, &repo, kit, Comments { select, ..shopping() });
    checked(Selection::By(|doc, anchor| doc.select(anchor["ids"].as_array().unwrap()))).unwrap_or_else(|failures| panic!("{failures:#?}"));
    checked(Selection::Never("a list on paper has no selection")).unwrap_or_else(|failures| panic!("{failures:#?}"));
    for (select, says) in [
        (Selection::By(|_, _| Ok(())), "selection: selecting one place and then another leaves the editor as it was"),
        (Selection::By(|_, _| Err("no caret".into())), "refusals: cannot select what the anchor is on: no caret"),
        (Selection::Never(""), "refusals: the kit does not say why it has no selection"),
    ] {
        let failures = checked(select).unwrap_err();
        assert!(failures.iter().any(|failure| failure.starts_with(says)), "{says}: {failures:#?}");
    }
    let _ = std::fs::remove_dir_all(repo);
}

/// An agent's seconds reach the kit as ticks and come back as seconds: ticks where an agent reads are
/// a failure, which names the time that came back.
#[test]
fn an_agent_reads_a_time_in_seconds() {
    let _turn = lent_turn();
    let repo = repository("seconds");
    let kit = || Headless::<ShoppingDocument>::with_session_model(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    let ticks: fn(&mut RunAsAgent<'_>) -> Result<CommentPlaces, String> = |_| {
        let places = shopping().places;
        let mut places = places(&mut |_, _| Ok(Value::Null))?;
        places.anchor.listed["time"] = json!(Tick::from_seconds(1.5).unwrap().ticks());
        Ok(places)
    };
    let failures = check(MANIFEST, &repo, kit, Comments { places: ticks, ..shopping() }).unwrap_err();
    assert!(
        failures.iter().any(|failure| failure.starts_with("answers: after comment.add the anchor reads") && failure.contains("\"time\":1.5")),
        "{failures:#?}"
    );
    let _ = std::fs::remove_dir_all(repo);
}
