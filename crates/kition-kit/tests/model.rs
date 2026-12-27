// The object model over a contract 2 document: directly on a `KitSession`, and through an
// `Exchange` over the engine's change exchange.

use std::collections::BTreeSet;
use std::sync::Arc;

use kition_kit::kdm::{ActorId, DocId, KdmState, ObjectId, Origin, Schema, Tx, UndoScope, Version};
use kition_kit::session::model::{self, Exchange, KdmStatePort, ModelErrorCode};
use kition_kit::session::{BlobSink, BlobSource, Damage, KitError, KitModel, KitSession, KitSessionDocument, MemoryBlobs};
use kition_kit::{KitCommand, KitDocument};
use serde_json::{Map, Value, json};

#[path = "../../kition-kit-mock/src/grid_moves.rs"]
mod grid_moves;

const SCHEMA: &str = r#"{
  "kdm": 1, "kit": "kit.notes", "schemaVersion": 1, "root": "Board",
  "types": {
    "Board": { "fields": { "title": { "kind": "string" }, "notes": { "kind": "list", "of": "Note" },
      "rows": { "kind": "list", "of": "Note" }, "columns": { "kind": "list", "of": "Note" } } },
    "Note": { "fields": { "body": { "kind": "text" }, "done": { "kind": "boolean", "optional": true }, "opacity": { "kind": "number", "optional": true } } }
  }
}"#;

/// The one board title the kit refuses to repair (see [`Notes::validate`]).
pub const UNREPAIRABLE: &str = "unrepairable";

/// The body of a note the kit's repair deletes (see [`Notes::validate`]): a repair that must read
/// a text field to decide what to delete, as Kition Doc's removal of dangling anchors does.
pub const DISCARDED: &str = "discard";

/// The view: the notes' bodies in order.
#[derive(Debug, PartialEq)]
pub struct Notes(Vec<String>);

fn board(kdm_state: &KdmState) -> ObjectId {
    kdm_state.objects_of_type("Board").into_iter().next().unwrap_or_default()
}

impl KitModel for Notes {
    fn schema() -> Arc<Schema> {
        Arc::new(Schema::parse(SCHEMA).unwrap())
    }

    fn load(kdm_state: &KdmState, _blobs: &dyn BlobSource) -> Result<Self, KitError> {
        let mut bodies = Vec::new();
        for id in kdm_state.list(&board(kdm_state), "notes")? {
            if kdm_state.exists(&id) {
                bodies.push(kdm_state.text(&id, "body")?);
            }
        }
        Ok(Self(bodies))
    }

    fn apply(&mut self, kdm_state: &KdmState, _changed: &BTreeSet<ObjectId>, blobs: &dyn BlobSource) -> Result<Damage, KitError> {
        *self = Self::load(kdm_state, blobs)?;
        Ok(Damage::Full)
    }

    /// A changed note whose body reads [`DISCARDED`] is deleted with its entry in the board's
    /// list. A board titled exactly [`UNREPAIRABLE`] cannot be repaired: the import that brings
    /// that title fails (a server validating changes refuses it).
    fn validate(tx: &mut Tx<'_>, changed: &BTreeSet<ObjectId>) -> Result<bool, KitError> {
        let mut wrote = false;
        for id in changed {
            if tx.exists(id) && tx.object_type(id)? == "Board" && tx.get(id, "title")? == json!(UNREPAIRABLE) {
                return Err(KitError::new("a board cannot be called that"));
            }
            if tx.exists(id) && tx.object_type(id)? == "Note" && tx.text(id, "body")? == DISCARDED {
                for owner in tx.objects_of_type("Board") {
                    if let Some(at) = tx.list_items(&owner, "notes")?.iter().position(|note| note == id) {
                        tx.list_remove(&owner, "notes", at)?;
                    }
                }
                tx.delete(id)?;
                wrote = true;
            }
        }
        Ok(wrote)
    }

    fn import(_name: &str, _bytes: &[u8], _blobs: &mut dyn BlobSink, actor: ActorId) -> Result<KdmState, KitError> {
        let (kdm_state, ()) = KdmState::create_with(Self::schema(), DocId::new(), actor, &Origin::system("import"), |tx| {
            tx.create("Board", Map::from_iter([("title".to_owned(), json!("Ideas"))]))?;
            Ok(())
        })?;
        Ok(kdm_state)
    }

    fn export(&self, _kdm_state: &KdmState, _name: &str, _blobs: &dyn BlobSource) -> Result<Vec<u8>, KitError> {
        Ok(self.0.join("\n").into_bytes())
    }
}

pub struct NotesDocument(KitSession<Notes>, Vec<String>, Value);

#[test]
fn reread_keeps_agent_history_and_outside_register_values() {
    let mut document = open();
    let root = board(document.0.kdm_state());
    document.0.execute(&Origin::agent("agent"), |_, tx| Ok(tx.set(&root, "title", json!("Mine"))?)).unwrap();
    document
        .0
        .reread(|_, tx| {
            let note = tx.create("Note", Map::new())?;
            tx.text_insert(&note, "body", 0, "Outside")?;
            tx.list_insert(&root, "notes", 0, &note)?;
            Ok(())
        })
        .unwrap();
    assert!(document.0.undo_in(UndoScope::Agent).unwrap().0);
    assert_eq!(document.0.kdm_state().get(&root, "title").unwrap(), "Ideas");
    assert_eq!(document.0.model().0, vec!["Outside"]);
    document.0.redo_in(UndoScope::Agent).unwrap();
    document.0.reread(|_, tx| Ok(tx.set(&root, "title", json!("Outside wins"))?)).unwrap();
    assert!(document.0.undo_in(UndoScope::Agent).unwrap().0);
    assert_eq!(document.0.kdm_state().get(&root, "title").unwrap(), "Outside wins");
}

fn open() -> NotesDocument {
    NotesDocument(
        KitSession::import("ideas.notes", b"", Box::new(MemoryBlobs::default()), ActorId::from_u64(1).unwrap()).unwrap(),
        Vec::new(),
        Value::Null,
    )
}

impl KitDocument for NotesDocument {
    fn live_axis_moves(changes: &[u8]) -> Result<Vec<kition_kit::axis::AxisMove>, String> {
        grid_moves::live_axis_moves(changes)
    }

    fn remote_axis_moves(&mut self, moves: &[kition_kit::axis::AxisMove]) {
        self.2 = grid_moves::moved_editor_state(&self.2, moves).unwrap();
    }

    fn projected_objects(&self) -> Result<Vec<kition_kit::kdm::projection::ProjectedObject>, String> {
        let kdm_state = self.0.kdm_state();
        if !kdm_state.schema().types.contains_key("Line") {
            return Ok(vec![]);
        }
        Ok(vec![serde_json::from_value(json!({"id":"projected-title","type":"Line","fields":{"text":kdm_state.get(&board(kdm_state),"title").unwrap()},"at":{"parent":board(kdm_state).to_string(),"field":"lines","index":0}})).unwrap()])
    }
    fn editor_state(&self) -> Value {
        self.2.clone()
    }
    fn restore_editor_state(&mut self, saved: &Value) -> Result<(), String> {
        self.2 = saved.clone();
        Ok(())
    }
    fn set_context(&mut self, context: &kition_kit::CallContext) -> Result<(), String> {
        self.2 = serde_json::to_value(context).unwrap();
        if context.time == Some(-1.0) { Err("context unavailable".into()) } else { Ok(()) }
    }
    fn value_limits(&self) -> Option<kition_kit::ValueLimits> {
        Some(Box::new(|object, path| {
            (object["type"] == "Note" && path == "opacity").then(|| {
                serde_json::from_value(json!({"nullable":true,"minimum":0,"maximum":if object["fields"]["done"]==true {1} else {100}})).unwrap()
            })
        }))
    }
    fn batch_applied(&mut self) {
        self.1 = self.0.model().0.clone();
    }
    fn batch_settler(&self) -> Option<kition_kit::BatchSettler> {
        Some(Box::new(|tx| {
            for id in tx.objects_of_type("Note") {
                if let Some(value) = tx.get(&id, "opacity").map_err(|error| error.to_string())?.as_f64() {
                    tx.set(&id, "opacity", json!((value * 255.0).round() / 255.0)).map_err(|error| error.to_string())?;
                }
            }
            Ok(())
        }))
    }
    fn open(_name: &str, _bytes: &[u8]) -> Result<Self, String> {
        Ok(open())
    }
    fn create(_name: &str, _width: u32, _height: u32) -> Result<Self, String> {
        Ok(open())
    }
    fn width(&self) -> u32 {
        1
    }
    fn height(&self) -> u32 {
        1
    }
    fn revision(&self) -> u64 {
        0
    }
    fn dirty(&self) -> bool {
        false
    }
    fn render(&self, _x: f64, _y: f64, _scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn render_area(&self, _x0: i32, _y0: i32, _x1: i32, _y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        self.execute_as(command, params, &Origin::person("person:local"))
    }
    fn inspect(&self) -> Result<Value, String> {
        Ok(json!({ "canUndo": self.0.can_undo(), "canRedo": self.0.can_redo(), "notes": self.0.model().0 }))
    }
    fn commands(&self) -> Vec<KitCommand> {
        vec![
            KitCommand { id: "note.clear".into(), title: "Clear notes".into(), mutates: true, enabled: true, ..Default::default() },
            KitCommand { id: "board.new".into(), title: "New board".into(), mutates: true, enabled: true, ..Default::default() },
            KitCommand { id: "projection.rename".into(), title: "Rename the board".into(), mutates: true, enabled: true, ..Default::default() },
        ]
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        Ok(self.0.export(name.unwrap_or("ideas.notes"))?)
    }
    fn mark_saved(&mut self) {}
}

#[test]
fn conditional_limits_validate_live_metadata_and_reach_loads() {
    let mut doc = open();
    let created = model::session_batch(&mut doc, &json!({"ops":[{"op":"create","type":"Note","id":"n","fields":{"opacity":2}}]}), false).unwrap();
    assert!(created.is_object());
    let before = doc.0.kdm_state().state_hash().unwrap();
    let error = model::session_batch(&mut doc, &json!({"ops":[{"op":"set","target":"n","field":"done","value":true}]}), false).unwrap_err();
    assert_eq!(error.code, ModelErrorCode::InvalidValue);
    assert_eq!(doc.0.kdm_state().state_hash().unwrap(), before);
    model::session_batch(
        &mut doc,
        &json!({"ops":[{"op":"set","target":"n","field":"opacity","value":0.5},{"op":"set","target":"n","field":"done","value":true}]}),
        false,
    )
    .unwrap();
    let loaded = model::session_batch(&mut doc, &json!({"load":[{"target":"n"}]}), false).unwrap();
    assert_eq!(loaded["loaded"][0]["limits"]["opacity"]["maximum"], 1);
}

impl KitSessionDocument for NotesDocument {
    type Model = Notes;

    fn session(&self) -> &KitSession<Notes> {
        &self.0
    }

    fn session_mut(&mut self) -> &mut KitSession<Notes> {
        &mut self.0
    }

    /// `note.clear {except?: id}`: deletes every note but `except`.
    fn execute_as(&mut self, command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        if command == "caller.role" {
            return Ok(json!(kition_kit::dispatch::role().map(|role| format!("{role:?}"))));
        }
        if command == "board.new" {
            if params["named"] == true {
                let mut schema: Value = serde_json::from_str(SCHEMA).unwrap();
                schema["types"]["Board"]["fields"]["key"] = json!({"kind":"string","readOnly":true});
                schema["types"]["Board"]["toolId"] = json!({"field":"key","prefix":"board:"});
                let (kdm_state, _) =
                    KdmState::create_with(Arc::new(Schema::parse(&schema.to_string()).unwrap()), DocId::new(), ActorId::random(), origin, |tx| {
                        tx.create("Board", json!({"key":"replacement","title":"Ideas"}).as_object().unwrap().clone())
                    })
                    .unwrap();
                self.0 = KitSession::from_kdm_state(kdm_state, Box::new(MemoryBlobs::default())).unwrap();
                return Ok(json!({"created":true}));
            }
            *self = open();
            return Ok(json!({"created":true}));
        }
        if command == "projection.rename" {
            self.0
                .execute(origin, |_, tx| {
                    let root = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
                    tx.set(&root, "title", params["text"].clone())?;
                    Ok(())
                })
                .map_err(|error| error.to_string())?;
            return Ok(json!({"id":"projected-title"}));
        }
        if command == "context.echo" {
            return if params["fail"] == true { Err("command failed".into()) } else { Ok(self.2.clone()) };
        }
        if command != "note.clear" {
            return Err(format!("unknown command `{command}`"));
        }
        let keep = params["except"].as_str().map(ObjectId::from_string);
        let (removed, _) = self.0.execute(origin, |_, tx| {
            let owner = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
            let mut removed = 0;
            for (index, id) in tx.list_items(&owner, "notes")?.into_iter().enumerate().rev() {
                if Some(&id) != keep.as_ref() {
                    tx.list_remove(&owner, "notes", index)?;
                    tx.delete(&id)?;
                    removed += 1;
                }
            }
            Ok(removed)
        })?;
        Ok(json!({ "removed": removed }))
    }
}

impl KdmStatePort for NotesDocument {
    fn model_schema(&self) -> Arc<Schema> {
        Arc::new(self.0.kdm_state().schema().clone())
    }
    fn model_export(&mut self, since: &[u8]) -> Result<Vec<u8>, String> {
        let since = if since.is_empty() { Version::empty() } else { Version::decode(since).map_err(|error| error.to_string())? };
        Ok(self.0.export_changes(&since)?)
    }
    fn model_import(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.0.import_changes(bytes).map(|_| ()).map_err(String::from)
    }
    fn model_command(&mut self, command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        KitSessionDocument::execute_as(self, command, params, origin)
    }
    fn model_commands(&self) -> Vec<KitCommand> {
        KitDocument::commands(self)
    }
    fn model_open_kdm_state(_name: &str, snapshot: &[u8], _blobs: &[u8]) -> Result<Self, String> {
        Ok(Self(KitSession::open_snapshot(snapshot, Box::new(MemoryBlobs::default()), ActorId::random())?, Vec::new(), Value::Null))
    }
    /// A file that starts with `foreign` is another program's: this kit makes no draft of it.
    fn model_open_draft(name: &str, file: &dyn Fn() -> Result<Vec<u8>, String>, snapshot: &[u8], blobs: &[u8]) -> Result<Self, String> {
        if file()?.starts_with(b"foreign") {
            return Err("another program made this file".into());
        }
        Self::model_open_kdm_state(name, snapshot, blobs)
    }
}

#[test]
fn both_model_adapters_read_and_edit_computed_objects_without_storing_them() {
    for exchange in [false, true] {
        let mut schema: Value = serde_json::from_str(SCHEMA).unwrap();
        schema["types"]["Board"]["fields"]["lines"] = json!({"kind":"list","of":"Line"});
        schema["types"]["Line"] = json!({"projected":true,"fields":{"text":{"kind":"string"}},"projectedOps":{"set.text":{"command":"projection.rename","params":{"text":"value"}}}});
        let mut kdm_state = KdmState::create(Arc::new(Schema::parse(&schema.to_string()).unwrap()), DocId::new(), ActorId::random()).unwrap();
        kdm_state
            .transact(&Origin::system("test"), |tx| tx.create("Board", json!({"title":"Before"}).as_object().unwrap().clone()).map(|_| ()))
            .unwrap();
        let mut document = NotesDocument(KitSession::from_kdm_state(kdm_state, Box::new(MemoryBlobs::default())).unwrap(), vec![], Value::Null);
        let request = json!({"ops":[{"op":"set","target":"projected-title","field":"text","value":"After"}],"objects":true,"load":[{"target":"root"},{"target":"projected-title"}]});
        let answer =
            if exchange { Exchange::new().batch(&mut document, &request, false) } else { model::session_batch(&mut document, &request, false) }
                .unwrap();
        assert_eq!(answer["loaded"][0]["fields"]["lines"], json!(["projected-title"]));
        assert_eq!(answer["loaded"][1]["fields"]["text"], "After");
        assert!(document.0.kdm_state().objects_of_type("Line").is_empty());
        assert_eq!(kition_kit::premise::read(&document, "projected", &json!({})).unwrap()[0]["fields"]["text"], "After");
    }
}

#[test]
fn batch_command_context_is_applied_and_restored_by_both_adapters() {
    for exchange in [false, true] {
        for failure in ["none", "command", "context"] {
            let mut document = open();
            let saved = json!({"time":9,"on":["person"]});
            document.2 = saved.clone();
            let time = if failure == "context" { -1.0 } else { 2.5 };
            let request = json!({"ops":[{"op":"command","id":"context.echo","params":{"fail":failure=="command"},"on":["agent"],"at":{"part":{"track":"V1"},"time":time}}]});
            let answer =
                if exchange { Exchange::new().batch(&mut document, &request, false) } else { model::session_batch(&mut document, &request, false) };
            if failure == "none" {
                assert_eq!(answer.unwrap()["results"][0], json!({"on":["agent"],"part":{"track":"V1"},"time":2.5}));
            } else {
                assert_eq!(answer.unwrap_err().code, ModelErrorCode::CommandFailed);
            }
            assert_eq!(document.editor_state(), saved, "exchange={exchange}, failure={failure}");
        }
    }
}

pub fn add_notes() -> Value {
    json!({ "origin": { "kind": "agent", "principal": "agent:test" }, "ops": [
        { "op": "create", "type": "Note", "in": "root.notes", "ref": "$a" },
        { "op": "text.insert", "target": "$a", "field": "body", "index": 0, "text": "first" },
        { "op": "create", "type": "Note", "in": "root.notes", "ref": "$b" },
        { "op": "text.set", "target": "$b", "field": "body", "text": "second" },
        { "op": "command", "id": "note.clear", "params": { "except": "$b" } },
        { "op": "set", "target": "$b", "field": "done", "value": true },
    ], "load": [{ "target": "root" }, { "target": "$b", "fields": ["body", "done"] }] })
}

#[test]
fn a_session_batch_edits_the_view_and_undoes_as_one_step() {
    let mut document = open();
    let answer = model::session_batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!(answer["results"][4], json!({ "removed": 1 }));
    assert_eq!(answer["loaded"][0]["fields"]["title"], "Ideas");
    assert_eq!(answer["loaded"][1]["fields"], json!({ "body": "second", "done": true }));
    assert_eq!(document.0.model().0, vec!["second".to_owned()]);
    // The batch ran as the agent: the person's undo does not take it back (KitModel M12a).
    assert!(!document.0.can_undo());
    assert!(document.0.undo_in(UndoScope::Agent).unwrap().0);
    assert!(document.0.model().0.is_empty(), "the whole batch is one undo step");
    assert!(!document.0.can_undo_in(UndoScope::Agent));
}

/// A kit that keeps an undo label of its own per step keeps as many as the session's
/// `undo_depth`: a batch, the commands in it included, is one step.
#[test]
fn a_session_batch_is_one_step_of_the_undo_depth() {
    let mut document = open();
    assert_eq!(document.0.undo_depth(UndoScope::Agent), 0);
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!((document.0.undo_depth(UndoScope::Agent), document.0.undo_depth(UndoScope::Person)), (1, 0));
    assert!(!document.0.in_undo_group());
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!(document.0.undo_depth(UndoScope::Agent), 2);
    assert!(document.0.undo_in(UndoScope::Agent).unwrap().0);
    assert_eq!((document.0.undo_depth(UndoScope::Agent), document.0.redo_depth(UndoScope::Agent)), (1, 1));
}

#[test]
fn a_session_batch_refuses_writes_when_read_only_and_describes_commands() {
    let mut document = open();
    let error = model::session_batch(&mut document, &add_notes(), true).unwrap_err();
    assert_eq!(error.code, ModelErrorCode::ReadOnly);
    let described = model::session_describe(&document);
    assert_eq!(described["kit"], "kit.notes");
    assert_eq!(described["commands"][0]["id"], "note.clear");
    assert_eq!(described["types"]["Note"]["fields"]["body"], json!({ "kind": "text" }));
}

#[test]
fn direct_and_exchange_batches_refresh_the_kits_cached_state() {
    for direct in [true, false] {
        let mut document = open();
        let request = json!({"ops":[{"op":"create","type":"Note","in":"root.notes","ref":"$n"},{"op":"text.set","target":"$n","field":"body","text":"cached"}]});
        let mut exchange = Exchange::new();
        if direct {
            model::session_batch(&mut document, &request, false).unwrap();
        } else {
            exchange.batch(&mut document, &request, false).unwrap();
        }
        assert_eq!(document.1, vec!["cached"], "kit cache must follow the model on direct={direct}");
        let note = document.0.kdm_state().list(&board(document.0.kdm_state()), "notes").unwrap()[0].clone();
        let delete = json!({"ops":[{"op":"delete","target":note.as_str()}]});
        if direct {
            model::session_batch(&mut document, &delete, false).unwrap();
        } else {
            exchange.batch(&mut document, &delete, false).unwrap();
        }
        assert!(document.1.is_empty());
        let prefix = json!({"ops":[{"op":"create","type":"Note","in":"root.notes","ref":"$prefix"},{"op":"text.set","target":"$prefix","field":"body","text":"committed prefix"},{"op":"command","id":"missing"}]});
        let refused = if direct { model::session_batch(&mut document, &prefix, false) } else { exchange.batch(&mut document, &prefix, false) };
        assert!(refused.is_err());
        assert_eq!(document.1, vec!["committed prefix"], "the callback must precede the failed command");
        document.1.clear();
        let read = json!({"load":[{"target":"root"}]});
        if direct {
            model::session_batch(&mut document, &read, true).unwrap();
        } else {
            exchange.batch(&mut document, &read, true).unwrap();
        }
        assert!(document.1.is_empty(), "reads must not notify");
    }
}

/// A batch the engine refuses is taken back in the exchange's scratch KDM state, which keeps its
/// log and then follows the engine: what changed since a version before it is still told
/// (`model.changes`), where a KDM state loaded again from the engine's snapshot holds no history
/// before its load.
#[test]
fn an_exchange_keeps_what_changed_since_a_version_across_a_refused_batch() {
    let mut document = open();
    let mut exchange = Exchange::new();
    let before = exchange.kdm_state(&mut document).unwrap().version();
    exchange.batch(&mut document, &json!({"ops":[{"op":"set","target":"root","field":"title","value":"Kept"}]}), false).unwrap();
    let error =
        exchange.batch(&mut document, &json!({"ops":[{"op":"set","target":"root","field":"title","value":UNREPAIRABLE}]}), false).unwrap_err();
    assert!(error.message.contains("refused"), "{error}");
    let kdm_state = exchange.kdm_state(&mut document).unwrap();
    assert_eq!(kdm_state.version(), document.0.kdm_state().version());
    let changes = kdm_state.changes_since(&before).unwrap();
    assert_eq!(changes.changed.len(), 1);
    // This engine keeps an import its repair refuses: the scratch KDM state follows it.
    let engine = document.0.kdm_state();
    assert_eq!(kdm_state.get(&board(kdm_state), "title").unwrap(), engine.get(&board(engine), "title").unwrap());
}

#[test]
fn exchange_follows_a_replacement_document_without_importing_old_edits() {
    let mut document = open();
    let mut exchange = Exchange::new();
    exchange.batch(&mut document, &json!({"ops":[{"op":"set","target":"root","field":"title","value":"Old document"}]}), false).unwrap();
    let old_id = document.0.kdm_state().doc_id().to_string();
    let answer = exchange
        .batch(
            &mut document,
            &json!({"ops":[{"op":"command","id":"board.new"},{"op":"set","target":"root","field":"title","value":"Replacement"}],"load":[{"target":"root"}]}),
            false,
        )
        .unwrap();
    assert_ne!(document.0.kdm_state().doc_id().to_string(), old_id);
    assert_eq!(answer["loaded"][0]["fields"]["title"], "Replacement");
    assert_eq!(document.0.kdm_state().get(&board(document.0.kdm_state()), "title").unwrap(), "Replacement");
}

#[test]
fn an_exchange_edits_the_engine_through_its_changes() {
    let mut document = open();
    let mut exchange = Exchange::new();
    let answer = exchange.batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!(answer["loaded"][1]["fields"], json!({ "body": "second", "done": true }));
    // The engine's own view follows: it took the changes as a collaborator's.
    assert_eq!(document.0.model().0, vec!["second".to_owned()]);
    // An edit the engine makes itself reaches the next batch.
    document
        .0
        .execute(&Origin::person("user:a"), |_, tx| {
            let note = tx.objects_of_type("Note").into_iter().next().ok_or("no note")?;
            tx.text_insert(&note, "body", 0, "the ")?;
            Ok(())
        })
        .unwrap();
    let read = exchange.batch(&mut document, &json!({ "load": [{ "target": "root", "fields": ["notes"] }] }), false).unwrap();
    let note = read["loaded"][0]["fields"]["notes"][0].as_str().unwrap().to_owned();
    let read = exchange
        .batch(
            &mut document,
            &json!({ "ops": [{ "op": "text.insert", "target": note, "field": "body", "index": 10, "text": "!" }], "load": [{ "target": note }] }),
            false,
        )
        .unwrap();
    assert_eq!(read["loaded"][0]["fields"]["body"], "the second!");
    assert_eq!(document.0.model().0, vec!["the second!".to_owned()]);
    let described = exchange.describe(&mut document).unwrap();
    assert_eq!(described["rootId"], json!(board(document.0.kdm_state()).to_string()));
}

/// regressions/issue-kdm-shallow-export: a document forked as a new document
/// (`copy_as_new_document`, what `file.fork` writes into a file) is a shallow KDM state. The
/// object model over the change exchange loads the engine's "every change" export, and an agent's
/// draft opens from it; both work on a fork as on any document, and the draft merges back.
#[test]
fn an_exchange_and_a_draft_work_on_a_document_forked_as_a_new_document() {
    let source = open();
    let fork = source.0.kdm_state().copy_as_new_document(DocId::new(), ActorId::from_u64(2).unwrap()).unwrap();
    let mut document = NotesDocument(KitSession::from_kdm_state(fork, Box::new(MemoryBlobs::default())).unwrap(), Vec::new(), Value::Null);
    let mut exchange = Exchange::new();
    let described = exchange.describe(&mut document).unwrap();
    assert_eq!(described["rootId"], json!(board(document.0.kdm_state()).to_string()));
    let answer = exchange.batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!(answer["loaded"][1]["fields"], json!({ "body": "second", "done": true }));
    assert_eq!(document.0.model().0, vec!["second".to_owned()]);
    // An agent's draft: every change, opened as a KDM state of its own, edited, and merged back.
    let all = document.model_export(&[]).unwrap();
    let mut draft = NotesDocument::model_open_kdm_state("ideas.notes", &all, &[]).unwrap();
    assert_eq!(draft.0.kdm_state().doc_id(), document.0.kdm_state().doc_id());
    let base = draft.0.version();
    let mut draft_exchange = Exchange::new();
    draft_exchange.batch(&mut draft, &json!({ "ops": [{ "op": "set", "target": "root", "field": "title", "value": "Drafted" }] }), false).unwrap();
    let changes = draft.model_export(&base.encode()).unwrap();
    document.model_import(&changes).unwrap();
    let read = exchange.batch(&mut document, &json!({ "load": [{ "target": "root", "fields": ["title"] }] }), false).unwrap();
    assert_eq!(read["loaded"][0]["fields"]["title"], "Drafted");
}

#[test]
fn a_kdm_state_opens_without_a_file_and_refuses_what_validate_cannot_repair() {
    let mut first = open();
    let snapshot = first.0.snapshot().unwrap();
    let mut second = NotesDocument::model_open_kdm_state("ideas.notes", &snapshot, &[]).unwrap();
    assert_eq!(second.0.kdm_state().doc_id(), first.0.kdm_state().doc_id());
    let write = |document: &mut NotesDocument, title: &'static str| {
        let before = document.0.version();
        document
            .0
            .execute(&Origin::person("user:a"), |_, tx| {
                let owner = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
                tx.set(&owner, "title", json!(title))?;
                Ok(())
            })
            .unwrap();
        document.0.export_changes(&before).unwrap()
    };
    let fine = write(&mut first, "fine");
    second.model_import(&fine).unwrap();
    assert_eq!(second.0.kdm_state().get(&board(second.0.kdm_state()), "title").unwrap(), json!("fine"));
    let refused = write(&mut first, UNREPAIRABLE);
    assert!(second.model_import(&refused).is_err());
}

#[test]
fn a_session_answers_the_schema_it_reads_and_its_newest_author_schema() {
    let mut document = open();
    assert_eq!(kition_kit::session::__schema_version(&document), 1);
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    assert_eq!(kition_kit::session::__author_schema_version(&document), Some(1));
}

fn set_title(session: &mut KitSession<Notes>, origin: &Origin, title: &'static str) {
    let root = board(session.kdm_state());
    session.execute(origin, |_, tx| Ok(tx.set(&root, "title", json!(title))?)).unwrap();
}

fn title(document: &NotesDocument) -> Value {
    document.0.kdm_state().get(&board(document.0.kdm_state()), "title").unwrap()
}

/// The engine members a draft's review uses: `compareChanges` changes nothing, `mergeChanges` takes
/// the draft in as one undo step of the person and answers the damage, what changed and the undo
/// scope of its step, and a
/// merge the KDM refuses fails and changes nothing.
#[test]
fn a_draft_is_compared_and_merged_through_the_engine_members() {
    let mut document = open();
    let mut draft = document.0.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = draft.version();
    set_title(&mut draft, &Origin::agent("agent:test"), "Drafted");
    let changes = draft.export_changes(&base).unwrap();

    let compared: Value = serde_json::from_str(&kition_kit::session::__compare_changes(&document, &changes).unwrap()).unwrap();
    let root = board(document.0.kdm_state()).to_string();
    assert_eq!(compared["changed"][0]["id"], json!(root));
    assert_eq!(compared["changed"][0]["edits"][0]["after"], "Drafted");
    assert_eq!(title(&document), "Ideas", "a comparison changes nothing");

    let merged: Value =
        serde_json::from_str(&kition_kit::session::__merge_changes(&mut document, &changes, r#"["agent","agent:test",null]"#).unwrap()).unwrap();
    assert_eq!(merged["damage"], json!({ "kind": "full" }));
    assert_eq!(merged["summary"]["changed"][0]["id"], json!(root));
    // Recorded with the agent's origin, the step is the person's, and the answer says so (M12a).
    assert_eq!(merged["scope"], json!("person"));
    assert_eq!(title(&document), "Drafted");
    // The person approved the draft: their Undo takes the whole merge back.
    assert!(document.0.can_undo());
    assert!(document.0.undo().unwrap().0);
    assert_eq!(title(&document), "Ideas");

    // The document and the draft both changed the title since the fork: refused, nothing changes.
    let mut other = document.0.fork(ActorId::from_u64(3).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = other.version();
    set_title(&mut other, &Origin::agent("agent:test"), "Other");
    let changes = other.export_changes(&base).unwrap();
    set_title(&mut document.0, &Origin::person("user:a"), "Mine");
    assert!(kition_kit::session::__compare_changes(&document, &changes).is_err());
    assert!(kition_kit::session::__merge_changes(&mut document, &changes, r#"["agent","agent:test",null]"#).is_err());
    assert_eq!(title(&document), "Mine");
    assert!(kition_kit::session::__merge_changes(&mut document, &changes, "not an origin").is_err());
}

/// `restoreState` writes a stored state (a snapshot, or content) over the document as one undo step
/// of the person, keeping the object ids, and refuses another document's.
#[test]
fn restore_state_writes_a_stored_state_as_one_undo_step() {
    let mut document = open();
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    let snapshot = document.0.snapshot().unwrap();
    let content = document.0.content_snapshot().unwrap();
    let notes = document.0.kdm_state().objects_of_type("Note");
    set_title(&mut document.0, &Origin::person("user:a"), "Changed");
    document
        .0
        .execute(&Origin::person("user:a"), |_, tx| {
            let owner = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
            tx.list_remove(&owner, "notes", 0)?;
            Ok(())
        })
        .unwrap();
    assert!(document.0.model().0.is_empty());

    let person = r#"["person","user:a",null]"#;
    let damage: Value = serde_json::from_str(&kition_kit::session::__restore_state(&mut document, &snapshot, person).unwrap()).unwrap();
    assert_eq!(damage, json!({ "kind": "full" }));
    assert_eq!(title(&document), "Ideas");
    assert_eq!(document.0.model().0, vec!["second".to_owned()]);
    assert_eq!(document.0.kdm_state().objects_of_type("Note"), notes, "the restored objects keep their ids");
    // One step: Undo brings back the state before the restore.
    assert!(document.0.undo().unwrap().0);
    assert_eq!(title(&document), "Changed");
    assert!(document.0.model().0.is_empty());

    // Content (no version) restores the same; a state equal to the document's changes nothing.
    kition_kit::session::__restore_state(&mut document, &content, person).unwrap();
    assert_eq!(title(&document), "Ideas");
    let version = document.0.version();
    let damage: Value = serde_json::from_str(&kition_kit::session::__restore_state(&mut document, &content, person).unwrap()).unwrap();
    assert_eq!(damage, json!({ "kind": "none" }));
    assert_eq!(document.0.version(), version);

    // Another document's snapshot is refused and changes nothing.
    let stranger = open().0.snapshot().unwrap();
    assert!(kition_kit::session::__restore_state(&mut document, &stranger, person).is_err());
    assert_eq!(document.0.version(), version);
}

/// `changesSince` answers a receipt for a version the KDM state's log holds, and no change set (with
/// why) for one it does not.
#[test]
fn changes_since_answers_a_receipt_or_why_there_is_none() {
    let mut document = open();
    let since = document.0.version().encode();
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    let answer: Value = serde_json::from_str(&kition_kit::session::__changes_since(&document, &since)).unwrap();
    assert_eq!(answer["changes"]["created"].as_array().map(Vec::len), Some(1));
    assert_eq!(answer["changes"]["created"][0]["type"], "Note");

    let now: Value = serde_json::from_str(&kition_kit::session::__changes_since(&document, &document.0.version().encode())).unwrap();
    assert_eq!(now["changes"]["created"], json!([]));

    let stranger = open().0.version().encode();
    let missing: Value = serde_json::from_str(&kition_kit::session::__changes_since(&document, &stranger)).unwrap();
    assert_eq!(missing["changes"], Value::Null);
    assert!(missing["unavailable"].as_str().is_some_and(|why| !why.is_empty()));
    let garbled: Value = serde_json::from_str(&kition_kit::session::__changes_since(&document, &[1, 2, 3])).unwrap();
    assert_eq!(garbled["changes"], Value::Null);
}

/// `modelReply` names an agent's reply's objects by their tool ids (keys and values, nested), keeps
/// text that merely contains an id, leaves a reply as it is without tool ids, and never changes
/// the document's own ids.
#[test]
fn model_reply_names_objects_by_their_tool_ids_and_leaves_the_document_alone() {
    let mut document = open();
    let plain = json!({ "target": board(document.0.kdm_state()).to_string() });
    let answered: Value = serde_json::from_str(&kition_kit::session::__model_reply(&document, &plain.to_string()).unwrap()).unwrap();
    assert_eq!(answered, plain, "a schema without tool ids leaves the reply as it is");

    KitSessionDocument::execute_as(&mut document, "board.new", json!({ "named": true }), &Origin::person("user:a")).unwrap();
    let root = board(document.0.kdm_state()).to_string();
    let mut details = Map::new();
    details.insert(root.clone(), json!([root.clone()]));
    let reply = json!({ "details": details, "diagnostics": [{ "target": { "object": root.clone() } }], "literal": format!("text {root}") });
    let shown: Value = serde_json::from_str(&kition_kit::session::__model_reply(&document, &reply.to_string()).unwrap()).unwrap();
    assert_eq!(
        shown,
        json!({ "details": { "board:replacement": ["board:replacement"] }, "diagnostics": [{ "target": { "object": "board:replacement" } }], "literal": format!("text {root}") })
    );
    assert_eq!(board(document.0.kdm_state()).to_string(), root, "the document keeps its own ids");
    assert!(kition_kit::session::__model_reply(&document, "not json").is_err());
}

/// Replaces a note's body with `text`.
fn write_body(session: &mut KitSession<Notes>, origin: &Origin, note: &ObjectId, text: &str) {
    session
        .execute(origin, |_, tx| {
            let len = tx.text_len(note, "body")?;
            tx.text_delete(note, "body", 0, len)?;
            Ok(tx.text_insert(note, "body", 0, text)?)
        })
        .unwrap();
}

/// A kit's repair that reads a text field runs inside the merge (data model 6.6, D9): a draft
/// that rewrites a note's body to [`DISCARDED`] merges with the note deleted by the repair in the
/// same change, so one Undo gives back the exact state before the merge and one Redo the exact
/// repaired state. The draft's comparison runs the same repair on its copy: the preview is what
/// accepting gives, and it changes nothing.
#[test]
fn a_repair_that_reads_text_is_part_of_the_merge_and_of_its_preview() {
    let mut document = open();
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    let note = document.0.kdm_state().list(&board(document.0.kdm_state()), "notes").unwrap()[0].clone();
    let mut draft = document.0.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = draft.version();
    write_body(&mut draft, &Origin::agent("agent:test"), &note, DISCARDED);
    let changes = draft.export_changes(&base).unwrap();
    // The document changed since the fork: the draft's changes merge by the rules (D1).
    set_title(&mut document.0, &Origin::person("user:a"), "Mine");
    let before = document.0.state_hash().unwrap();
    let version = document.0.version();

    let compared = document.0.compare_changes(&changes).unwrap().to_json();
    let preview = document.0.merged_state(&changes).unwrap();
    assert_eq!((document.0.version(), document.0.state_hash().unwrap()), (version.clone(), before.clone()), "a preview changes nothing");
    assert!(
        compared["deleted"].as_array().unwrap().iter().any(|deleted| deleted["id"] == json!(note.to_string())),
        "the preview has the repair: {compared}"
    );
    let engine: Value = serde_json::from_str(&kition_kit::session::__compare_changes(&document, &changes).unwrap()).unwrap();
    assert_eq!(engine, compared, "compareChanges answers the repaired comparison");

    let (scope, _) = document.0.merge_changes(&changes, &Origin::agent("agent:test")).unwrap();
    assert_eq!(scope, Some(UndoScope::Person));
    assert!(!document.0.kdm_state().exists(&note), "the repair read the merged body and deleted the note");
    assert!(document.0.model().0.is_empty());
    assert_eq!(document.0.kdm_state().state_json().unwrap(), preview, "the preview is the merge");
    assert_eq!(document.0.kdm_state().diff_since(&version).unwrap().to_json(), compared, "the comparison is what the merge changed");
    let repaired = document.0.state_hash().unwrap();
    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), before, "one undo: the exact state before the merge");
    assert_eq!(document.0.model().0, vec!["second".to_owned()]);
    assert!(document.0.redo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), repaired, "one redo: the exact repaired state");
}

/// The repair inside a restore reads the text the restore writes in the same transaction (its
/// staged text): a stored state whose note reads [`DISCARDED`] is restored with the note deleted,
/// and one Undo gives back the exact state before.
#[test]
fn a_restores_repair_reads_the_text_the_restore_writes() {
    let mut document = open();
    model::session_batch(&mut document, &add_notes(), false).unwrap();
    let note = document.0.kdm_state().list(&board(document.0.kdm_state()), "notes").unwrap()[0].clone();
    let person = Origin::person("user:a");
    write_body(&mut document.0, &person, &note, DISCARDED);
    let stored = document.0.snapshot().unwrap();
    write_body(&mut document.0, &person, &note, "kept");
    let before = document.0.state_hash().unwrap();
    assert_ne!(document.0.restore_state(&stored, &person).unwrap(), Damage::None);
    assert!(!document.0.kdm_state().exists(&note), "the repair read the restored body");
    assert!(document.0.kdm_state().list(&board(document.0.kdm_state()), "notes").unwrap().is_empty());
    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), before, "one undo: the exact state before the restore");
    assert_eq!(document.0.model().0, vec!["kept".to_owned()]);
}

/// Adds a note reading `body` at the top of the board.
fn add_note(session: &mut KitSession<Notes>, origin: &Origin, body: &str) -> ObjectId {
    let root = board(session.kdm_state());
    session
        .execute(origin, |_, tx| {
            let note = tx.create("Note", Map::new())?;
            tx.text_insert(&note, "body", 0, body)?;
            tx.list_insert(&root, "notes", 0, &note)?;
            Ok(note)
        })
        .unwrap()
        .0
}

/// A draft whose only change the kit's repair takes back (it adds a note reading [`DISCARDED`],
/// which the repair deletes: Kition Scene's draft parenting a cube to a light deleted meanwhile,
/// reduced) merges as nothing: no change, no undo step, the version and `undo_depth` stay,
/// `mergeChanges` answers `scope: null`, and the person's Undo takes back their own last step,
/// exactly (case regressions/issue-merge-changing-nothing).
#[test]
fn a_merge_its_repair_takes_back_entirely_records_no_step() {
    let mut document = open();
    let start = document.0.state_hash().unwrap();
    set_title(&mut document.0, &Origin::person("user:a"), "Mine");
    let mut draft = document.0.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = draft.version();
    add_note(&mut draft, &Origin::agent("agent:test"), DISCARDED);
    let changes = draft.export_changes(&base).unwrap();
    let (before, version) = (document.0.state_hash().unwrap(), document.0.version());
    let (depth, touches) = (document.0.undo_depth(UndoScope::Person), document.0.undo_touches_in(UndoScope::Person));
    assert!(document.0.compare_changes(&changes).unwrap().is_empty(), "the preview is what accepting gives: nothing");

    let merged: Value =
        serde_json::from_str(&kition_kit::session::__merge_changes(&mut document, &changes, r#"["agent","agent:test",null]"#).unwrap()).unwrap();
    assert_eq!(merged["scope"], Value::Null, "no step was recorded: {merged}");
    assert_eq!(merged["damage"], json!({ "kind": "none" }));
    for list in ["created", "changed", "deleted"] {
        assert_eq!(merged["summary"][list], json!([]), "{merged}");
    }
    assert_eq!((document.0.state_hash().unwrap(), document.0.version()), (before, version));
    assert_eq!(document.0.undo_depth(UndoScope::Person), depth);
    assert_eq!(document.0.undo_touches_in(UndoScope::Person), touches);
    assert_eq!(document.0.merge_changes(&changes, &Origin::person("user:a")).unwrap(), (None, Damage::None), "also as the person's merge");

    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), start, "the person's Undo takes back their title, exactly");
    assert!(!document.0.can_undo());
}

/// A restore whose writes the repair takes back entirely (the stored state differs only by a note
/// reading [`DISCARDED`]) changes nothing either: no step, the version stays.
#[test]
fn a_restore_its_repair_takes_back_entirely_records_no_step() {
    let mut document = open();
    let start = document.0.state_hash().unwrap();
    let person = Origin::person("user:a");
    set_title(&mut document.0, &person, "Mine");
    let titled = document.0.state_hash().unwrap();
    add_note(&mut document.0, &person, DISCARDED);
    let stored = document.0.snapshot().unwrap();
    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), titled);
    let (version, depth) = (document.0.version(), document.0.undo_depth(UndoScope::Person));

    assert_eq!(document.0.restore_state(&stored, &person).unwrap(), Damage::None);
    let damage: Value =
        serde_json::from_str(&kition_kit::session::__restore_state(&mut document, &stored, r#"["person","user:a",null]"#).unwrap()).unwrap();
    assert_eq!(damage, json!({ "kind": "none" }));
    assert_eq!((document.0.state_hash().unwrap(), document.0.version(), document.0.undo_depth(UndoScope::Person)), (titled, version, depth));
    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), start);
}

/// Writes a kit computes from its view of the merged state (here: the board's title counts the
/// notes the view shows) join the merge's undo step (`KitSession::merge_changes_with`): one Undo
/// gives back the exact state before the merge, one Redo the merge with them. Writes that take
/// back all the merge did leave no step. Joining a step that does not hold the newest change is
/// refused (case regressions/issue-merge-follow-up-in-step).
#[test]
fn writes_from_the_view_after_a_merge_join_its_undo_step() {
    let mut document = open();
    let person = Origin::person("user:a");
    let agent = Origin::agent("agent:test");
    set_title(&mut document.0, &person, "Mine");
    let mut draft = document.0.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = draft.version();
    add_note(&mut draft, &agent, "idea");
    let changes = draft.export_changes(&base).unwrap();
    let (before, depth) = (document.0.state_hash().unwrap(), document.0.undo_depth(UndoScope::Person));

    let (scope, damage) = document
        .0
        .merge_changes_with(&changes, &agent, |view, tx| {
            let root = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
            tx.set(&root, "title", json!(format!("{} notes", view.0.len())))?;
            Ok(())
        })
        .unwrap();
    assert_eq!(scope, Some(UndoScope::Person));
    assert_ne!(damage, Damage::None);
    assert_eq!(title(&document), "1 notes", "the follow-up read the refreshed view");
    assert_eq!(document.0.undo_depth(UndoScope::Person), depth + 1);
    let after = document.0.state_hash().unwrap();
    assert!(document.0.undo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), before, "one undo: the exact state before the merge");
    assert!(document.0.model().0.is_empty());
    assert!(document.0.redo().unwrap().0);
    assert_eq!(document.0.state_hash().unwrap(), after, "one redo: the merge with its follow-up");
    assert!(document.0.undo().unwrap().0);

    // A follow-up that drops the note the merge added: the step changes nothing and is dropped.
    let mut draft = document.0.fork(ActorId::from_u64(3).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    let base = draft.version();
    add_note(&mut draft, &agent, "idea");
    let changes = draft.export_changes(&base).unwrap();
    let (scope, _) = document
        .0
        .merge_changes_with(&changes, &agent, |view, tx| {
            if view.0.iter().any(|body| body == "idea") {
                let root = tx.objects_of_type("Board").into_iter().next().ok_or("no board")?;
                let notes = tx.list_items(&root, "notes")?;
                for (at, id) in notes.iter().enumerate().rev() {
                    if tx.text(id, "body")? == "idea" {
                        tx.list_remove(&root, "notes", at)?;
                        tx.delete(id)?;
                    }
                }
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(scope, None);
    assert_eq!((document.0.state_hash().unwrap(), document.0.undo_depth(UndoScope::Person)), (before, depth));
    assert!(document.0.undo().unwrap().0);
    assert_eq!(title(&document), "Ideas", "the person's Undo takes back their own step");

    // Only the step holding the newest change can be joined.
    set_title(&mut document.0, &person, "Again");
    let root = board(document.0.kdm_state());
    document.0.execute(&Origin::system("other"), |_, tx| Ok(tx.set(&root, "title", json!("System"))?)).unwrap();
    let version = document.0.version();
    assert!(document.0.execute_in_step(UndoScope::Person, &person, |_, tx| Ok(tx.set(&root, "title", json!("Joined"))?)).is_err());
    assert!(document.0.record_in_step(UndoScope::Person, &person, |tx| Ok(tx.set(&root, "title", json!("Joined"))?)).is_err());
    assert_eq!((document.0.version(), title(&document)), (version, json!("System")));
}

// regressions/issue-host-steps-check
#[test]
fn a_kit_that_takes_a_hosts_step_in_the_editors_form_is_told() {
    use kition_kit::testing::check_host_steps;
    let steps = json!([
        { "command": "shape.add", "as": "first", "params": { "text": "One" } },
        { "command": "shape.set", "params": { "id": "$first" } },
    ]);
    // A kit in little: its document is a count, and only an agent's form has typed ids.
    let kit = |listed: fn(&kition_kit::kdm::Origin) -> bool| {
        move |count: &mut u32, step: &Value, origin: &kition_kit::kdm::Origin| {
            *count += 1;
            let id = if listed(origin) { json!(format!("shape:{count}")) } else { json!(*count) };
            match step["params"].get("id") {
                Some(given) if given.is_string() != listed(origin) => Err(format!("no shape {given}")),
                _ => Ok(json!({ "id": id })),
            }
        }
    };
    assert_eq!(check_host_steps(&steps, || 0, kit(|origin| kition_kit::dispatch::takes_listed_form(origin.kind))), Ok(2));
    let told = check_host_steps(&steps, || 0, kit(|origin| origin.kind == kition_kit::kdm::OriginKind::Agent)).unwrap_err();
    assert_eq!(told, r#"step 0: answer.id is "shape:1" for an agent, 1 for a host"#);
    // Who wrote a comment differs: the agent in one answer, the host in the other. Another `author` is as
    // any other member.
    let authors = |agent: Value, host: Value| {
        move |_: &mut u32, _: &Value, origin: &kition_kit::kdm::Origin| {
            let asked = origin.kind == kition_kit::kdm::OriginKind::Agent;
            Ok(json!({ "author": if asked { agent.clone() } else { host.clone() } }))
        }
    };
    let author = |host: Value| authors(json!("agent:test"), host);
    let wrote = json!([{ "command": "comment.reply", "params": {} }]);
    let of_host = kition_kit::comments::author_of(&kition_kit::kdm::Origin::system("test"));
    assert_eq!(check_host_steps(&wrote, || 0, author(json!(of_host))), Ok(0));
    let drawn = json!([{ "command": "shape.set", "params": {} }]);
    let told = check_host_steps(&drawn, || 0, author(json!(of_host))).unwrap_err();
    assert!(told.starts_with(r#"step 0: answer.author is "agent:test" for an agent"#), "only a comment has a writer: {told}");
    let told = check_host_steps(&wrote, || 0, authors(json!("shape:1"), json!("slide:1"))).unwrap_err();
    assert_eq!(told, r#"step 0: answer.author is "shape:1" for an agent, "slide:1" for a host"#);
    let told = check_host_steps(&wrote, || 0, author(Value::Null)).unwrap_err();
    assert_eq!(told, r#"step 0: answer.author is "agent:test" for an agent, null for a host"#);
    let named = json!([{ "command": "shape.set", "params": { "id": "shape:9" } }]);
    let told = check_host_steps(&named, || 0, kit(|origin| origin.kind == kition_kit::kdm::OriginKind::Agent)).unwrap_err();
    assert_eq!(told, r#"a host's step 0 ("shape.set"): no shape "shape:9""#);
}

// regressions/issue-host-run-in-open-editor
#[test]
fn a_step_in_the_published_form_runs_as_the_headless_kit_runs_it() {
    let mut document = open();
    let system = r#"["system","kdm","emailsync"]"#;
    let mut role = |published: bool, origin: &str| {
        if published {
            kition_kit::session::__execute_published(&mut document, "caller.role", "{}", origin)
        } else {
            kition_kit::session::__execute_as(&mut document, "caller.role", "{}", origin)
        }
        .unwrap()
    };
    // The engine sees the caller a headless host's gate names, so it reads the parameters in the
    // form its tools list; the editor's own call names none.
    assert_eq!(role(true, system), r#""System""#);
    assert_eq!(role(true, r#"["agent","local"]"#), r#""Agent""#);
    assert_eq!(role(true, r#"["person","local"]"#), r#""Person""#);
    assert_eq!(role(false, system), "null");
    assert_eq!(kition_kit::dispatch::role(), None, "no gate stays behind");
    // The page has no list of what may run: a command that runs others is not refused its own.
    assert!(
        kition_kit::dispatch::in_published_form(kition_kit::dispatch::Role::System, || kition_kit::dispatch::may_run("note.clear", &json!({})))
            .is_ok()
    );
}

// The fixture exports exactly the bindings a session kit gets from the SDK.
kition_kit::export_kit_document!(NotesDocument as "NotesDocument");
kition_kit::export_kit_session!(NotesDocument as "NotesDocument");

#[cfg(target_arch = "wasm32")]
mod wasm_live {
    use super::*;
    use kition_kit::wasm_bindgen::prelude::*;
    use wasm_bindgen_test::wasm_bindgen_test;

    #[wasm_bindgen(module = "/tests/wasm/live.cjs")]
    extern "C" {
        #[wasm_bindgen(catch, js_name = editAcrossKdmStates)]
        fn edit_across_kdm_states(writer: JsValue, reader: JsValue, note: &str) -> Result<(), JsValue>;
        #[wasm_bindgen(catch, js_name = readThroughPort)]
        fn read_through_port(doc: JsValue) -> Result<(), JsValue>;
        #[wasm_bindgen(js_name = pageTime)]
        fn page_time() -> f64;
        #[wasm_bindgen(js_name = withOffset)]
        fn with_offset(offset: f64, read: &mut dyn FnMut());
    }

    /// The page's clock and time zone, read as every kit reads them (case
    /// sdk.platform.clock/page).
    #[wasm_bindgen_test]
    fn the_clock_is_the_pages() {
        use kition_kit::clock;
        let before = page_time() as i64;
        let now = clock::now();
        assert!((before..=page_time() as i64).contains(&now), "{now}");
        let mut offsets = Vec::new();
        // Shanghai today, and Istanbul before 1910 as Chromium 156 answers it.
        for offset in [-480.0, -116.933_333_333_333_34, 186.466_666_666_666_67] {
            with_offset(offset, &mut || offsets.push((clock::local_offset(0), clock::to_local(0))));
        }
        assert_eq!(offsets, [(480, 28_800_000), (116, 6_960_000), (-186, -11_160_000)]);
    }

    #[wasm_bindgen_test]
    fn default_live_bindings_edit_across_kdm_states() -> Result<(), JsValue> {
        let mut writer = open();
        let note = add_note(&mut writer.0, &Origin::person("writer"), "");
        let peer = writer.0.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
        let reader = NotesDocument(peer, Vec::new(), Value::Null);
        edit_across_kdm_states(__kition_kit_export::WebDocument(writer).into(), __kition_kit_export::WebDocument(reader).into(), &note.to_string())
    }

    // A kit may supply its own mutable export to flush buffered edits.
    mod mutable {
        use super::*;
        use kition_kit::session;
        kition_kit::export_kit_document!(NotesDocument as "MutableNotesDocument");

        impl __kition_kit_export::WebDocument {
            pub fn export_changes(&mut self, since: &[u8]) -> Result<Vec<u8>, JsError> {
                session::__export_changes(&self.0, since).map_err(|error| JsError::new(&error))
            }

            pub fn import_changes(&mut self, changes: &[u8]) -> Result<String, JsError> {
                session::__import_changes(&mut self.0, changes).map_err(|error| JsError::new(&error))
            }
        }

        // A kit without `export_kit_session!` exports its comment members from `CommentMembers`.
        impl kition_kit::comments::CommentMembers for NotesDocument {
            fn reconcile_comments(&mut self, part: &kition_kit::kdm::comments_part::KitionComments) -> Result<Value, String> {
                kition_kit::session::KitSessionDocument::reconcile_comments(self, part)
                    .map(|damage| serde_json::to_value(damage).unwrap_or(Value::Null))
            }
            fn set_comment_role(&mut self, role: kition_kit::comments::Role) {
                self.0.set_comment_role(role);
            }
            fn set_comment_name(&mut self, name: &str) {
                self.0.set_comment_name(name);
            }
        }
        kition_kit::export_comment_members!(__kition_kit_export::WebDocument as "MutableNotesDocument");
    }

    #[wasm_bindgen_test]
    fn hand_written_mutable_port_serves_live_reads() -> Result<(), JsValue> {
        read_through_port(mutable::__kition_kit_export::WebDocument(open()).into())
    }
}

#[test]
fn live_repair_is_in_the_export_and_a_refusal_preserves_the_pending_step() {
    let mut a = open().0;
    let note = add_note(&mut a, &Origin::person("user:a"), "");
    let mut b = a.fork(ActorId::from_u64(2).unwrap(), Box::new(MemoryBlobs::default())).unwrap();
    a.start_live(30).unwrap();
    b.start_live(30).unwrap();
    write_body(&mut a, &Origin::person("a"), &note, "dis");
    write_body(&mut b, &Origin::person("b"), &note, "card");
    let batch = a.export_live().unwrap();
    a.accept_live(31, &batch).unwrap();
    b.receive_live(31, &batch).unwrap();
    assert!(!b.kdm_state().exists(&note));
    let repaired = b.export_live().unwrap();
    a.receive_live(32, &repaired).unwrap();
    b.accept_live(32, &repaired).unwrap();
    assert_eq!(a.snapshot().unwrap(), b.snapshot().unwrap());
    assert!(b.undo().unwrap().0);
    assert_eq!(b.kdm_state().text(&note, "body").unwrap(), "dis");

    set_title(&mut a, &Origin::person("a"), "remote");
    set_title(&mut b, &Origin::person("b"), UNREPAIRABLE);
    let remote = a.export_live().unwrap();
    let pending = b.export_live().unwrap();
    let before = b.snapshot().unwrap();
    assert!(b.receive_live(33, &remote).unwrap_err().to_string().contains("a board cannot be called that"));
    assert_eq!(b.export_live().unwrap(), pending);
    assert_eq!(b.snapshot().unwrap(), before);
}

#[test]
fn touched_objects_leaves_the_open_session_at_its_preview_version() {
    let mut preview = open().0;
    let note = add_note(&mut preview, &Origin::person("writer"), "");
    let mut writer = preview.fork(ActorId::random(), Box::new(MemoryBlobs::default())).unwrap();
    write_body(&mut writer, &Origin::person("writer"), &note, "new text");
    let snapshot = preview.snapshot().unwrap();
    let changes = writer.export_changes(&preview.version()).unwrap();
    let objects = preview.touched_objects(&[changes]).unwrap();
    assert_eq!(objects, [std::collections::BTreeSet::from([note])]);
    assert_eq!(preview.snapshot().unwrap(), snapshot);
}

#[test]
fn grid_moves_describe_only_the_rebased_export_and_accepted_prefix() {
    use kition_kit::axis::{Axis, AxisMove, MoveKind};
    let mut local = open().0;
    let grid = board(local.kdm_state());
    let edit = |session: &mut KitSession<Notes>, field: &str, index: usize, insert: bool| {
        session
            .execute(&Origin::person("grid"), |_, tx| {
                if insert {
                    let row = tx.create("Note", Map::new())?;
                    tx.list_insert(&grid, field, index, &row)?;
                } else {
                    tx.list_remove(&grid, field, index)?;
                }
                Ok(())
            })
            .unwrap();
    };
    edit(&mut local, "rows", 0, true);
    let mut remote = local.fork(ActorId::random(), Box::new(MemoryBlobs::default())).unwrap();
    local.start_live(0).unwrap();
    remote.start_live(0).unwrap();
    let export = |s: &KitSession<Notes>| s.export_live_batch::<NotesDocument>().unwrap();
    let movement = |axis, at, kind| AxisMove { scope: grid.to_string(), axis, at, count: 1, kind };

    // Delete the original row while a peer inserts a new first row.
    edit(&mut local, "rows", 0, false);
    let old = export(&local);
    assert_eq!(old.axis_moves, [movement(Axis::Rows, 0, MoveKind::Delete)]);
    edit(&mut remote, "rows", 0, true);
    let incoming = export(&remote);
    remote.accept_live(1, &incoming.changes).unwrap();
    local.receive_live(1, &incoming.changes).unwrap();
    assert!(local.accept_live(2, &old.changes).is_err());
    let prefix = export(&local);
    assert_ne!(prefix.changes, old.changes);
    assert_eq!(prefix.axis_moves, [movement(Axis::Rows, 1, MoveKind::Delete)]);
    assert_eq!(prefix, export(&local));

    edit(&mut local, "columns", 0, true);
    edit(&mut local, "rows", 0, true);
    let suffix_moves = [movement(Axis::Columns, 0, MoveKind::Insert), movement(Axis::Rows, 0, MoveKind::Insert)];
    assert_eq!(export(&local).axis_moves, [prefix.axis_moves.as_slice(), &suffix_moves].concat());
    remote.receive_live(2, &prefix.changes).unwrap();
    local.accept_live(2, &prefix.changes).unwrap();
    let suffix = export(&local);
    assert_eq!(suffix.axis_moves, suffix_moves);
    remote.receive_live(3, &suffix.changes).unwrap();
    local.accept_live(3, &suffix.changes).unwrap();
    assert!(export(&local).changes.is_empty());
    assert!(export(&local).axis_moves.is_empty());
    assert_eq!(local.snapshot().unwrap(), remote.snapshot().unwrap());

    // Both editors remove the same line. Rebase cancels the local occurrence and its move.
    edit(&mut local, "rows", 0, false);
    edit(&mut remote, "rows", 0, false);
    let same_row = export(&remote);
    remote.accept_live(4, &same_row.changes).unwrap();
    local.receive_live(4, &same_row.changes).unwrap();
    assert!(export(&local).changes.is_empty());
    assert!(export(&local).axis_moves.is_empty());
    assert_eq!(local.snapshot().unwrap(), remote.snapshot().unwrap());
}
