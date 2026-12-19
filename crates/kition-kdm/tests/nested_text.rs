use std::sync::Arc;

use kition_kdm::batch::{self, KdmStateTarget};
use kition_kdm::{ActorId, DocId, KdmState, ObjectId, Schema};
use serde_json::{Value, json};

fn document() -> KdmState {
    let fixture: Value = serde_json::from_str(include_str!("../../../cases/regressions/issue-29-nested-text/input/model.json")).unwrap();
    let schema = Arc::new(Schema::parse(&fixture["schema"].to_string()).unwrap());
    let mut kdm_state = KdmState::create(schema, DocId::new(), ActorId::random()).unwrap();
    batch::run(&mut KdmStateTarget(&mut kdm_state), &fixture["setup"]).unwrap();
    kdm_state
}

#[test]
fn nested_text_operations_follow_owned_fields_and_unicode_indexes() {
    for (field, id) in [("body.paragraphs.0.text", "p"), ("body.captions.main.text", "caption")] {
        for (op, expected) in [
            (json!({"op":"text.insert","index":2,"text":"文"}), "A🙂文éZ"),
            (json!({"op":"text.delete","index":1,"count":3}), "AZ"),
            (json!({"op":"text.set","text":"New🙂"}), "New🙂"),
        ] {
            let mut kdm_state = document();
            let mut edit = op;
            edit["target"] = json!("shape");
            edit["field"] = json!(field);
            batch::run(&mut KdmStateTarget(&mut kdm_state), &json!({"ops":[edit]})).unwrap();
            assert_eq!(kdm_state.text(&ObjectId::from_string(id), "text").unwrap(), expected, "{field}");
        }
    }
}

#[test]
fn nested_text_operations_enforce_boundaries_atomically() {
    for field in ["linked.paragraphs.0.text", "body.paragraphs.1.text", "body.paragraphs.0.protected", "body.data.text", "body.paragraphs.99.text"] {
        for op in ["text.insert", "text.delete", "text.set"] {
            let mut kdm_state = document();
            let before = kdm_state.state_hash().unwrap();
            let error = batch::run(
                &mut KdmStateTarget(&mut kdm_state),
                &json!({"ops":[
                    {"op":"text.set","target":"p","field":"text","text":"Temporary"},
                    {"op":op,"target":"shape","field":field,"text":"New","index":0,"count":1}
                ]}),
            )
            .unwrap_err();
            assert_eq!(error.index, Some(1), "{op}/{field}: {error}");
            assert_eq!(error.code.as_str(), if field.ends_with("protected") { "read-only" } else { "invalid-op" }, "{op}/{field}: {error}");
            assert_eq!(kdm_state.state_hash().unwrap(), before);
        }
    }
}
