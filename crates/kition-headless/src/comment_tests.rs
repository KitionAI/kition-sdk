//! The shared comment commands (`kition_kit::comments`) in a kit served by kition-headless: what a
//! write that names a thread or a comment holds is Kition's, never each kit's code (a kit that
//! states it too is not counted twice), and a premise plan runs an agent's steps as the agent's
//! command runs, so a comment's author edits it in a planned run.

use std::collections::BTreeSet;
use std::sync::Arc;

use kition_kit::comments::{self, Anchors};
use kition_kit::kdm::{ActorId, DocId, KdmState, ObjectId, Origin, Schema, comment};
use kition_kit::session::{BlobSink, BlobSource, Damage, KitError, KitModel, KitSession, KitSessionDocument, MemoryBlobs};
use kition_kit::{KitCommand, KitDocument, Premise, Under};

use kition_kit_server::protocol::Origin as Wire;

use super::*;
use crate::test_support::lent_turn;
use crate::tests::{open, serve, workspace};

/// A page whose comments sit anywhere: the anchor `{ids: ["page"]}`.
struct Page;

impl Anchors for Page {
    fn schema(&self) -> Value {
        json!({ "type": "object", "x-khp-type": "kdm.CommentAnchor", "properties": { "ids": { "type": "array", "items": { "type": "string" } } } })
    }

    fn notation(&self) -> String {
        "{ids: [\"page\"]}".to_owned()
    }

    fn check(&self, _tx: &kition_kit::kdm::Tx<'_>, _value: &Value) -> kition_kit::session::Result<comment::CommentAnchor> {
        Ok(comment::CommentAnchor { ids: vec!["page".into()], ..comment::CommentAnchor::default() })
    }
}

struct Talk;

impl KitModel for Talk {
    fn schema() -> Arc<Schema> {
        let typed = |def: &str, tool: &str| {
            let mut def = serde_json::from_str::<Value>(def).unwrap();
            def["toolId"] = serde_json::from_str(tool).unwrap();
            def
        };
        let schema = json!({ "kdm": 1, "kit": "kit.talk", "schemaVersion": 1, "root": "Page", "types": {
            "Page": { "fields": { "title": { "kind": "string" } } },
            "CommentThread": typed(comment::COMMENT_THREAD_TYPE_JSON, comment::COMMENT_THREAD_TOOL_ID_JSON),
            "Comment": typed(comment::COMMENT_TYPE_JSON, comment::COMMENT_TOOL_ID_JSON)
        } });
        Arc::new(Schema::parse(&schema.to_string()).unwrap())
    }

    fn load(_kdm_state: &KdmState, _blobs: &dyn BlobSource) -> Result<Self, KitError> {
        Ok(Talk)
    }

    fn apply(&mut self, _kdm_state: &KdmState, _changed: &BTreeSet<ObjectId>, _blobs: &dyn BlobSource) -> Result<Damage, KitError> {
        Ok(Damage::Full)
    }

    fn validate(_tx: &mut kition_kit::kdm::Tx<'_>, _changed: &BTreeSet<ObjectId>) -> Result<bool, KitError> {
        Ok(false)
    }

    fn import(_name: &str, _bytes: &[u8], _blobs: &mut dyn BlobSink, actor: ActorId) -> Result<KdmState, KitError> {
        let (kdm_state, ()) = KdmState::create_with(Self::schema(), DocId::new(), actor, &Origin::system("import"), |tx| {
            tx.create("Page", Map::from_iter([("title".to_owned(), json!("Page"))]))?;
            Ok(())
        })?;
        Ok(kdm_state)
    }

    fn export(&self, _kdm_state: &KdmState, _name: &str, _blobs: &dyn BlobSource) -> Result<Vec<u8>, KitError> {
        Ok(Vec::new())
    }
}

/// A kit with the shared comment commands; `stated` says whether it states the comment premises
/// itself (as kition-html does), or leaves them to Kition.
struct TalkDocument(KitSession<Talk>, bool);

fn talk(stated: bool) -> TalkDocument {
    TalkDocument(KitSession::import("a.talk", b"", Box::new(MemoryBlobs::default()), ActorId::from_u64(1).unwrap()).unwrap(), stated)
}

impl KitDocument for TalkDocument {
    fn open(_name: &str, _bytes: &[u8]) -> Result<Self, String> {
        Ok(talk(false))
    }
    fn create(_name: &str, _width: u32, _height: u32) -> Result<Self, String> {
        Ok(talk(false))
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
        self.execute_as(command, params, &Origin::person(HOST_PERSON))
    }
    fn inspect(&self) -> Result<Value, String> {
        comments::list(self.0.kdm_state(), &json!({})).map_err(|error| error.to_string())
    }
    fn commands(&self) -> Vec<KitCommand> {
        comments::COMMANDS
            .iter()
            .map(|id| KitCommand { id: (*id).into(), title: (*id).into(), mutates: *id != "comment.list", enabled: true, ..Default::default() })
            .collect()
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        Ok(self.0.export(name.unwrap_or("a.talk"))?)
    }
    fn mark_saved(&mut self) {}
    fn fork_for_premises(&self) -> Result<Self, String> {
        Ok(TalkDocument(self.0.fork(ActorId::random(), Box::new(MemoryBlobs::default()))?, self.1))
    }
    /// The premise html states for a comment write, when this kit states its own.
    fn under(&self, command: &str, params: &Value) -> Result<Option<Under>, String> {
        if !self.1 {
            return Ok(None);
        }
        Ok(comments::premise(command, params).map(|premise| Under { premises: vec![premise], ..Default::default() }))
    }
}

impl KitSessionDocument for TalkDocument {
    type Model = Talk;

    fn session(&self) -> &KitSession<Talk> {
        &self.0
    }

    fn session_mut(&mut self) -> &mut KitSession<Talk> {
        &mut self.0
    }

    fn execute_as(&mut self, command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        if command == "comment.list" {
            return comments::list(self.0.kdm_state(), &params).map_err(|error| error.to_string());
        }
        let caller = comments::Caller::at(origin, "2026-12-11T09:00:00Z");
        let (value, _) = self.0.execute(origin, |_, tx| comments::write(tx, command, &params, &caller, &Page))?;
        Ok(value)
    }
}

fn talk_kit() -> KitInfo {
    KitInfo::from_manifest(
        r#"{ "khp": "1.0", "id": "kit.talk", "name": "Talk", "version": "0.0.0",
            "formats": [{ "id": "talk", "extensions": ["talk"], "role": "edit" }],
            "agent": { "prefix": "talk" }, "headless": { "executable": "kit-talk", "protocol": "kition-kit/1" } }"#,
        &[],
        &[],
    )
    .unwrap()
}

/// A thread with one comment, written by the agent; its ids.
fn thread_of_the_agent(kit: &mut Headless<TalkDocument>, id: &str) -> (String, String) {
    let first = Map::from_iter([("anchor".into(), json!({ "ids": ["page"] })), ("body".into(), json!("First"))]);
    let added = kit.execute(id, "comment.add", first, Wire::Agent).unwrap().result.unwrap();
    let thread = added["id"].as_str().unwrap().to_owned();
    let listed = kit.execute(id, "comment.list", Map::new(), Wire::Agent).unwrap().result.unwrap();
    (thread, listed["threads"][0]["comments"][0]["id"].as_str().unwrap().to_owned())
}

fn under(kit: &mut Headless<TalkDocument>, id: &str, command: &str, params: Value) -> Result<Value, RpcError> {
    kit.context_under(id, &Map::from_iter([("command".into(), json!(command)), ("params".into(), params)]))
}

/// What a write that names a thread or a comment holds is Kition's: a thread's `resolved` and
/// `anchor`, a comment's `body`, by the typed id, never where it is, in a kit that states nothing;
/// in a kit that states the same premise (kition-html, kition-note) it is held once. A new thread
/// holds nothing. Two writers: once another writer resolved the thread, the change set since the
/// agent's basis names that thread's `resolved`, which the agent's reply holds, so the guard
/// refuses the reply instead of writing it over the resolve.
#[test]
fn a_shared_comment_write_holds_what_it_reads_without_kit_code() {
    let _turn = lent_turn();
    let root = workspace("comment-premises");
    std::fs::write(root.join("a.talk"), b"").unwrap();
    for stated in [false, true] {
        let mut kit = Headless::<TalkDocument>::with_session_model(talk_kit());
        let folder = serve(&mut kit, &root);
        let info = open(&mut kit, &folder, "a.talk");
        let index = kit.position(&info.id).unwrap();
        kit.docs[index].doc.1 = stated;
        let (thread, comment) = thread_of_the_agent(&mut kit, &info.id);
        for (command, params, fields) in [
            ("comment.reply", json!({ "id": thread, "body": "Me too" }), json!(["resolved", "anchor"])),
            ("comment.resolve", json!({ "id": thread }), json!(["resolved", "anchor"])),
            ("comment.move", json!({ "id": thread, "anchor": { "ids": ["page"] } }), json!(["resolved", "anchor"])),
            ("comment.delete", json!({ "id": thread }), json!(["resolved", "anchor", "comments"])),
            ("comment.edit", json!({ "id": comment, "body": "Mine" }), json!(["body"])),
            ("comment.delete", json!({ "id": comment }), json!(["body"])),
        ] {
            let answer = under(&mut kit, &info.id, command, params).unwrap();
            assert_eq!(
                answer["premises"],
                json!([{ "id": params_id(&answer, &thread, &comment, &fields), "fields": fields, "positions": [] }]),
                "{command} stated={stated}"
            );
        }
        assert!(under(&mut kit, &info.id, "comment.add", json!({ "body": "New" })).is_err(), "a new thread holds nothing");

        // Two writers: the agent reads at `basis`, the person resolves the thread, and the change
        // set since the basis is on the field the agent's reply holds.
        let basis = kit.model("model.version", json!({ "documentId": info.id })).unwrap()["version"].clone();
        kit.execute(&info.id, "comment.resolve", Map::from_iter([("id".into(), json!(thread))]), Wire::User).unwrap();
        let changes = kit.model("model.changes", json!({ "documentId": info.id, "since": basis })).unwrap()["changes"].clone();
        let held = under(&mut kit, &info.id, "comment.reply", json!({ "id": thread, "body": "Me too" })).unwrap()["premises"][0].clone();
        let touched = changes.to_string();
        assert!(touched.contains(&format!("\"{thread}\"")) && touched.contains("\"resolved\""), "{changes}");
        assert_eq!((held["id"].clone(), held["fields"][0].clone()), (json!(thread), json!("resolved")));
        kit.close(&info.id, true).unwrap();
    }
    let _ = std::fs::remove_dir_all(root);
}

/// The id a premise of `fields` is on: the thread's for a thread's fields, else the comment's.
fn params_id(_answer: &Value, thread: &str, comment: &str, fields: &Value) -> String {
    if fields == &json!(["body"]) { comment.to_owned() } else { thread.to_owned() }
}

/// regressions: a premise plan ran an agent's steps as `premise-plan`, so the shared comment
/// commands' author check refused `comment.edit` of the agent's own comment in a planned run
/// ("only its author changes it"). The plan runs each step as the agent's command runs.
#[test]
fn a_planned_step_edits_the_agents_own_comment() {
    let _turn = lent_turn();
    let root = workspace("comment-plan");
    std::fs::write(root.join("a.talk"), b"").unwrap();
    let mut kit = Headless::<TalkDocument>::with_session_model(talk_kit());
    let folder = serve(&mut kit, &root);
    let info = open(&mut kit, &folder, "a.talk");
    let (thread, comment) = thread_of_the_agent(&mut kit, &info.id);
    let plan = kit
        .context_plan(
            &info.id,
            &Map::from_iter([
                ("action".into(), json!("begin")),
                ("step".into(), json!(0)),
                ("steps".into(), json!([{ "command": "comment.reply", "params": { "id": thread, "body": "Later" } }, { "command": "comment.edit", "params": { "id": comment, "body": "Edited" } }])),
            ]),
        )
        .unwrap_or_else(|error| panic!("the plan runs the author's edit: {error:?}"));
    assert!(plan["token"].is_string(), "{plan}");
    let _ = kit.context_plan(&info.id, &Map::from_iter([("action".into(), json!("end")), ("token".into(), plan["token"].clone())]));
    // The document itself is unchanged by planning.
    let listed = kit.execute(&info.id, "comment.list", Map::new(), Wire::Agent).unwrap().result.unwrap();
    assert_eq!(listed["threads"][0]["comments"].as_array().map(Vec::len), Some(1));
    kit.close(&info.id, true).unwrap();
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn the_premise_is_one_typed_id_and_none_for_other_ids() {
    assert_eq!(
        comments::premise("comment.reply", &json!({ "id": "thread:a" })),
        Some(Premise::on(json!("thread:a")).fields(["resolved", "anchor"]).positions(Vec::<String>::new()))
    );
    assert_eq!(comments::premise("comment.edit", &json!({ "id": "c7" })), None, "a kit's own comment ids are its own");
    assert_eq!(comments::premise("comment.add", &json!({ "id": "thread:a" })), None);
    let stated = Under { premises: vec![Premise::on(json!("thread:a")).fields(["resolved"])], ..Default::default() };
    assert_eq!(
        comments::with_premise("comment.resolve", &json!({ "id": "thread:a" }), Some(stated.clone())),
        Some(stated),
        "the kit's own premise stands"
    );
    assert_eq!(comments::with_premise("shape.move", &json!({ "id": "thread:a" }), None), None);
}

/// regressions: on the real server an agent's comments read `"author": "person:local"`, the
/// person's, in kition-html and kition-scene. A comment an agent writes is the agent's
/// (`agent:local`, the agent of the person it acts for) whether the kit takes the agent's name
/// (`command.agentLabel`, then the comment's display `name`) or not; the person's stay theirs.
#[test]
fn an_agents_comment_is_written_as_the_agent_with_or_without_its_name() {
    let _turn = lent_turn();
    let root = workspace("comment-author");
    std::fs::write(root.join("a.talk"), b"").unwrap();
    for labelled in [false, true] {
        let mut kit = Headless::<TalkDocument>::with_session_model(KitInfo { agent_label: labelled, ..talk_kit() });
        let folder = serve(&mut kit, &root);
        let info = open(&mut kit, &folder, "a.talk");
        let body = |text: &str| Map::from_iter([("body".into(), json!(text))]);
        let mut add = body("From the agent");
        add.insert("anchor".into(), json!({ "ids": ["page"] }));
        let added = if labelled {
            kit.execute_agent(&info.id, "comment.add", add, "claude-code-x3k9").unwrap()
        } else {
            kit.execute(&info.id, "comment.add", add, Wire::Agent).unwrap()
        };
        let thread = added.result.unwrap()["id"].as_str().unwrap().to_owned();
        let mut reply = body("From the person");
        reply.insert("id".into(), json!(thread));
        kit.execute(&info.id, "comment.reply", reply, Wire::User).unwrap();
        let listed = kit.execute(&info.id, "comment.list", Map::new(), Wire::Agent).unwrap().result.unwrap();
        let comments = &listed["threads"][0]["comments"];
        assert_eq!(comments[0]["author"], "agent:local", "labelled={labelled}: {listed}");
        assert_eq!(comments[0].get("name").cloned(), labelled.then(|| json!("claude-code-x3k9")), "labelled={labelled}: {listed}");
        assert_eq!(comments[1]["author"], HOST_PERSON, "{listed}");
        kit.close(&info.id, true).unwrap();
    }
    let _ = std::fs::remove_dir_all(root);
}

/// The document data a host keeps beside a file (review fix R2): the host brings its stored
/// comments part into a document opened from its file (`model.reconcileComments`), as an editor
/// does on opening, and reads the KDM state it stores with the part (`model.state`); a part that
/// does not read is refused, and a kit not on a session serves neither.
#[test]
fn the_host_brings_its_stored_comments_part_in_and_reads_the_state() {
    let _turn = lent_turn();
    let root = workspace("document-data");
    std::fs::write(root.join("a.talk"), b"").unwrap();
    let mut kit = Headless::<TalkDocument>::with_session_model(talk_kit());
    let folder = serve(&mut kit, &root);
    let info = open(&mut kit, &folder, "a.talk");
    let part = json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
        { "id": "thread:t1", "anchor": { "ids": ["page"] }, "resolved": false,
          "comments": [{ "id": "comment:c1", "author": "u_1", "name": "Ann", "body": "Kept beside the file" }] }
    ] });
    kit.model("model.reconcileComments", json!({ "documentId": info.id, "part": part })).unwrap();
    let listed = kit.execute(&info.id, "comment.list", Map::new(), Wire::Agent).unwrap().result.unwrap();
    assert_eq!(listed["threads"][0]["comments"][0]["body"], "Kept beside the file", "{listed}");
    let state = kit.model("model.state", json!({ "documentId": info.id })).unwrap();
    let snapshot = state["snapshot"].as_str().and_then(base64::decode).unwrap_or_default();
    assert!(!snapshot.is_empty(), "{state}");
    assert!(state["version"].as_str().and_then(base64::decode).is_some_and(|version| !version.is_empty()));
    assert!(kit.model("model.reconcileComments", json!({ "documentId": info.id, "part": { "format": "other" } })).is_err());
    let mut plain = Headless::<TalkDocument>::new(talk_kit());
    let folder = serve(&mut plain, &root);
    let info = open(&mut plain, &folder, "a.talk");
    let refused = plain.model("model.state", json!({ "documentId": info.id })).unwrap_err();
    assert_eq!(refused.code, RpcError::METHOD_NOT_FOUND);
}

/// A kit on [`KdmStatePort`] whose document is not on a session (cad, vector, sheet): its engine
/// answers the editor's comment members ([`comments::CommentMembers`]). The session inside is the
/// fake engine's own; the headless sees only the port and the members.
struct PortTalk(TalkDocument);

impl KitDocument for PortTalk {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        TalkDocument::open(name, bytes).map(Self)
    }
    fn create(name: &str, width: u32, height: u32) -> Result<Self, String> {
        TalkDocument::create(name, width, height).map(Self)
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
    fn render(&self, x: f64, y: f64, scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.0.render(x, y, scale, width, height)
    }
    fn render_area(&self, x0: i32, y0: i32, x1: i32, y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.0.render_area(x0, y0, x1, y1, width, height)
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        self.0.execute(command, params)
    }
    fn inspect(&self) -> Result<Value, String> {
        self.0.inspect()
    }
    fn commands(&self) -> Vec<KitCommand> {
        KitDocument::commands(&self.0)
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        self.0.save(name)
    }
    fn mark_saved(&mut self) {}
}

impl KdmStatePort for PortTalk {
    fn model_schema(&self) -> Arc<Schema> {
        Talk::schema()
    }
    fn model_export(&mut self, since: &[u8]) -> Result<Vec<u8>, String> {
        kition_kit::session::__export_changes(&self.0, since)
    }
    fn model_import(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.0.0.import_changes(bytes).map(|_| ()).map_err(|error| error.to_string())
    }
    fn model_command(&mut self, command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        self.0.execute_as(command, params, origin)
    }
    fn model_commands(&self) -> Vec<KitCommand> {
        KitDocument::commands(&self.0)
    }
}

impl comments::CommentMembers for PortTalk {
    fn reconcile_comments(&mut self, part: &kition_kit::kdm::comments_part::KitionComments) -> Result<Value, String> {
        self.0.0.reconcile_comments(part).map(|damage| serde_json::to_value(damage).unwrap_or(Value::Null)).map_err(|error| error.to_string())
    }
    fn set_comment_role(&mut self, _role: comments::Role) {}
    fn set_comment_name(&mut self, _name: &str) {}
}

/// The document data of a kit on [`KdmStatePort`] whose document is not on a session (a `.dxf`'s,
/// an `.svg`'s, a `.csv`'s home comments): the host brings its stored comments part in through the
/// document's comment members, and the KDM state it stores with the part is the document's own
/// (its id, its version, the comments brought in); without `with_comment_members` neither method
/// is served, and the home comments were lost when the session ended.
#[test]
fn a_kdm_state_port_document_serves_document_data_through_its_comment_members() {
    let _turn = lent_turn();
    let root = workspace("port-document-data");
    std::fs::write(root.join("a.talk"), b"").unwrap();
    let mut kit = Headless::<PortTalk>::with_kdm_state_port(talk_kit()).with_comment_members();
    let folder = serve(&mut kit, &root);
    let info = open(&mut kit, &folder, "a.talk");
    let part = json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
        { "id": "thread:t1", "anchor": { "ids": ["page"] }, "resolved": false,
          "comments": [{ "id": "comment:c1", "author": "u_1", "name": "Ann", "body": "Kept beside the file" }] }
    ] });
    kit.model("model.reconcileComments", json!({ "documentId": info.id, "part": part })).unwrap();
    let listed = kit.execute(&info.id, "comment.list", Map::new(), Wire::Agent).unwrap().result.unwrap();
    assert_eq!(listed["threads"][0]["comments"][0]["body"], "Kept beside the file", "{listed}");
    // A comment the agent adds after it is in the state the host stores too.
    let add = Map::from_iter([("anchor".into(), json!({ "ids": ["page"] })), ("body".into(), json!("From the agent"))]);
    kit.execute(&info.id, "comment.add", add, Wire::Agent).unwrap();
    let state = kit.model("model.state", json!({ "documentId": info.id })).unwrap();
    let snapshot = state["snapshot"].as_str().and_then(base64::decode).unwrap();
    let stored = KdmState::load(Talk::schema(), &snapshot, ActorId::random()).unwrap();
    let engine = kit.docs[kit.position(&info.id).unwrap()].doc.0.0.kdm_state();
    assert_eq!(stored.doc_id(), engine.doc_id(), "the stored state is the document's, under its own id");
    assert_eq!(state["version"].as_str().and_then(base64::decode), Some(engine.version().encode()), "{state}");
    let bodies: Vec<String> = comments::list(&stored, &json!({})).unwrap()["threads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|thread| thread["comments"][0]["body"].as_str().unwrap_or_default().to_owned())
        .collect();
    assert_eq!(bodies.len(), 2, "{bodies:?}");
    assert!(bodies.contains(&"Kept beside the file".to_owned()) && bodies.contains(&"From the agent".to_owned()), "{bodies:?}");
    assert!(kit.model("model.reconcileComments", json!({ "documentId": info.id, "part": { "format": "other" } })).is_err());
    let mut plain = Headless::<PortTalk>::with_kdm_state_port(talk_kit());
    let folder = serve(&mut plain, &root);
    let info = open(&mut plain, &folder, "a.talk");
    for method in DOCUMENT_DATA_FEATURES {
        let refused = plain.model(method, json!({ "documentId": info.id, "part": part })).unwrap_err();
        assert_eq!(refused.code, RpcError::METHOD_NOT_FOUND, "{method}");
    }
    let _ = std::fs::remove_dir_all(root);
}
