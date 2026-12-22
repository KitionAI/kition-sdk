//! Standard 2.0 A21a: a stored value the document's schema does not allow is a diagnostic every
//! kit served by kition-headless answers, with no code of the kit's: `file.check` lists it beside
//! the kit's own diagnostics, on the object's tool id.

use std::collections::BTreeSet;
use std::sync::Arc;

use kition_kit::diagnostics::{Diagnostic, Severity};
use kition_kit::kdm::{ActorId, KdmState, ObjectId, Origin, Schema, comment};
use kition_kit::session::{BlobSink, BlobSource, Damage, KitError, KitModel, KitSession, KitSessionDocument, MemoryBlobs};
use kition_kit::{KitCommand, KitDocument};

use kition_kit_server::protocol::Origin as Wire;

use super::*;
use crate::test_support::lent_turn;
use crate::tests::{open, serve, workspace};

struct Reel;

impl KitModel for Reel {
    fn schema() -> Arc<Schema> {
        let typed = |def: &str, tool: &str| {
            let mut def = serde_json::from_str::<Value>(def).unwrap();
            def["toolId"] = serde_json::from_str(tool).unwrap();
            def
        };
        let schema = json!({ "kdm": 1, "kit": "kit.reel", "schemaVersion": 1, "root": "Reel", "types": {
            "Reel": { "fields": { "clips": { "kind": "list", "of": "Clip" }, "threads": { "kind": "list", "of": "CommentThread" } } },
            "Clip": {
                "toolId": { "field": "number", "prefix": "clip:" },
                "fields": { "number": { "kind": "integer", "readOnly": true }, "speed": { "kind": "number", "minimum": 0.25, "maximum": 4 }, "hidden": { "kind": "boolean" } }
            },
            "CommentThread": typed(comment::COMMENT_THREAD_TYPE_JSON, comment::COMMENT_THREAD_TOOL_ID_JSON),
            "Comment": typed(comment::COMMENT_TYPE_JSON, comment::COMMENT_TOOL_ID_JSON)
        } });
        Arc::new(Schema::parse(&schema.to_string()).unwrap())
    }

    fn load(_kdm_state: &KdmState, _blobs: &dyn BlobSource) -> Result<Self, KitError> {
        Ok(Reel)
    }

    fn apply(&mut self, _kdm_state: &KdmState, _changed: &BTreeSet<ObjectId>, _blobs: &dyn BlobSource) -> Result<Damage, KitError> {
        Ok(Damage::Full)
    }

    fn validate(_tx: &mut kition_kit::kdm::Tx<'_>, _changed: &BTreeSet<ObjectId>) -> Result<bool, KitError> {
        Ok(false)
    }

    fn import(_name: &str, bytes: &[u8], _blobs: &mut dyn BlobSink, actor: ActorId) -> Result<KdmState, KitError> {
        Ok(KdmState::load_content(Self::schema(), bytes, actor)?)
    }

    fn export(&self, kdm_state: &KdmState, _name: &str, _blobs: &dyn BlobSource) -> Result<Vec<u8>, KitError> {
        Ok(kdm_state.content_snapshot()?)
    }
}

/// A film-like kit whose file is its KDM content, read leniently as every kit's is: a speed that is
/// no number plays at 1. Its own check says one thing, about the whole document.
struct ReelDocument(KitSession<Reel>);

impl KitDocument for ReelDocument {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        Ok(Self(KitSession::import(name, bytes, Box::new(MemoryBlobs::default()), ActorId::random())?))
    }
    fn create(_name: &str, _width: u32, _height: u32) -> Result<Self, String> {
        Err("not here".into())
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
        Ok(json!({}))
    }
    fn commands(&self) -> Vec<KitCommand> {
        vec![KitCommand { id: "clip.speed".into(), title: "Set the speed".into(), mutates: true, enabled: true, ..Default::default() }]
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        Ok(self.0.export(name.unwrap_or("a.reel"))?)
    }
    fn mark_saved(&mut self) {}
    fn check(&self) -> Vec<Diagnostic> {
        vec![Diagnostic::new("reel.no-title", Severity::Warning, "The reel has no title.")]
    }
}

impl KitSessionDocument for ReelDocument {
    type Model = Reel;

    fn session(&self) -> &KitSession<Reel> {
        &self.0
    }

    fn session_mut(&mut self) -> &mut KitSession<Reel> {
        &mut self.0
    }

    fn execute_as(&mut self, _command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        let (value, _) = self.0.execute(origin, |_, tx| {
            for clip in tx.objects_of_type("Clip") {
                tx.set(&clip, "speed", params["speed"].clone())?;
            }
            Ok(Value::Null)
        })?;
        Ok(value)
    }
}

impl KdmStatePort for ReelDocument {
    fn model_schema(&self) -> Arc<Schema> {
        Reel::schema()
    }
    fn model_export(&mut self, since: &[u8]) -> Result<Vec<u8>, String> {
        kition_kit::session::__export_changes(self, since)
    }
    fn model_import(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.0.import_changes(bytes).map(|_| ()).map_err(|error| error.to_string())
    }
    fn model_command(&mut self, command: &str, params: Value, origin: &Origin) -> Result<Value, String> {
        self.execute_as(command, params, origin)
    }
    fn model_commands(&self) -> Vec<KitCommand> {
        KitDocument::commands(self)
    }
}

fn reel_kit() -> KitInfo {
    KitInfo::from_manifest(
        r#"{ "khp": "1.0", "id": "kit.reel", "name": "Reel", "version": "0.0.0",
            "formats": [{ "id": "reel", "extensions": ["reel"], "role": "edit" }],
            "agent": { "prefix": "reel" }, "headless": { "executable": "kit-reel", "protocol": "kition-kit/1" } }"#,
        &[],
        &[],
    )
    .unwrap()
}

/// A reel's content with `clips` clips of `speed`, and a comment thread holding `resolved`.
fn reel(clips: usize, speed: &str, resolved: &str) -> Vec<u8> {
    let mut lines: Vec<String> = (0..clips)
        .map(|n| format!("\"c{n:03}\":{{\"$type\":\"Clip\",\"number\":{n},\"speed\":{speed}}}"))
        .chain([
            "\"d\":{\"$type\":\"Comment\",\"author\":\"ann\",\"body\":\"Look\"}".to_owned(),
            format!("\"t\":{{\"$type\":\"CommentThread\",\"anchor\":{{}},\"comments\":[\"d\"],\"resolved\":{resolved}}}"),
        ])
        .collect();
    let ids: Vec<String> = (0..clips).map(|n| format!("\"c{n:03}\"")).collect();
    lines.push(format!("\"reel\":{{\"$type\":\"Reel\",\"clips\":[{}],\"threads\":[\"t\"]}}", ids.join(",")));
    lines.sort();
    format!(
        "{{\"kdm\":1,\"kit\":\"kit.reel\",\"docId\":\"0193a5c4-0000-7000-8000-000000000001\",\"schemaVersion\":1,\"objects\":{{\n{}\n}}}}\n",
        lines.join(",\n")
    )
    .into_bytes()
}

fn both() -> [Headless<ReelDocument>; 2] {
    [Headless::with_session_model(reel_kit()), Headless::with_kdm_state_port(reel_kit())]
}

/// regressions: a file whose `speed` is the text "fast", or whose thread is `resolved: "yes"`,
/// opened and was read as speed 1 and an open thread, and `file.check` answered no word of it.
#[test]
fn a_check_tells_each_stored_value_the_schema_does_not_allow() {
    let _turn = lent_turn();
    let root = workspace("invalid-value");
    let bytes = reel(1, "\"fast\"", "\"yes\"");
    std::fs::write(root.join("a.reel"), &bytes).unwrap();
    for mut kit in both() {
        let folder = serve(&mut kit, &root);
        let info = open(&mut kit, &folder, "a.reel");
        let found = kit.check(&info.id).unwrap();
        let codes: Vec<(&str, &Value)> =
            found["diagnostics"].as_array().unwrap().iter().map(|found| (found["code"].as_str().unwrap(), &found["target"])).collect();
        assert_eq!(
            codes,
            [
                ("reel.no-title", &json!({})),
                ("reel.invalid-value", &json!({ "objectId": "clip:0", "path": "speed" })),
                ("reel.invalid-value", &json!({ "objectId": "thread:t", "path": "resolved" })),
            ],
            "{found}"
        );
        assert_eq!(found["diagnostics"][1]["severity"], "warning");
        assert_eq!(
            found["diagnostics"][1]["message"],
            "`speed` stores \"fast\", which its schema does not allow (expects a number, not a string): the file keeps the value, but it may be read as absent or as the default."
        );
        // Without the kit's own check: what an inspection adds.
        let stored = kit.check_stored(&info.id).unwrap();
        assert_eq!(stored["diagnostics"].as_array().unwrap()[..], found["diagnostics"].as_array().unwrap()[1..]);
        // The document is as it was, and written again the value is no longer told.
        assert!(!kit.document(&info.id).unwrap().dirty);
        assert_eq!(kit.docs[kit.position(&info.id).unwrap()].doc.save(None).unwrap(), bytes);
        kit.execute(&info.id, "clip.speed", Map::from_iter([("speed".into(), json!(2))]), Wire::Agent).unwrap();
        let after = kit.check_stored(&info.id).unwrap();
        assert_eq!(after["diagnostics"].as_array().map(Vec::len), Some(1), "{after}");
        kit.close(&info.id, true).unwrap();
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_valid_document_and_a_long_list_of_faults() {
    let _turn = lent_turn();
    let root = workspace("invalid-values");
    std::fs::write(root.join("a.reel"), reel(1, "2", "true")).unwrap();
    std::fs::write(root.join("b.reel"), reel(100, "9", "true")).unwrap();
    for mut kit in both() {
        let folder = serve(&mut kit, &root);
        let info = open(&mut kit, &folder, "a.reel");
        assert_eq!(kit.check_stored(&info.id).unwrap(), json!({ "diagnostics": [] }));
        let info = open(&mut kit, &folder, "b.reel");
        let found = kit.check_stored(&info.id).unwrap();
        let found = found["diagnostics"].as_array().unwrap();
        assert_eq!(found.len(), 21, "twenty of them, then how many more");
        assert!(found[0]["message"].as_str().unwrap().contains("(expects a number, at least 0.25 and at most 4)"), "{}", found[0]);
        assert_eq!(found[20]["target"], json!({}));
        assert!(found[20]["message"].as_str().unwrap().starts_with("80 more stored values "), "{}", found[20]);
    }
    let _ = std::fs::remove_dir_all(root);
}
