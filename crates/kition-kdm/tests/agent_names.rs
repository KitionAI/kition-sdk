//! A type's agent names (KitObjectModel OM10): the names an agent reads and writes for stored
//! members, checked with the schema and told by `model/describe`.
#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use kition_kdm::{ActorId, AgentName, DocId, KdmError, Origin, Replica, Schema, batch};
use serde_json::{Map, Value, json};

fn schema(names: Value) -> Result<Schema, KdmError> {
    Schema::parse(
        &json!({ "kdm": 1, "kit": "kit.names", "schemaVersion": 1, "root": "Element", "types": { "Element": {
            "fields": { "position": { "kind": "json", "optional": true }, "size": { "kind": "json", "optional": true }, "rotation": { "kind": "number", "optional": true }, "kind": { "kind": "json", "optional": true }, "name": { "kind": "string", "optional": true } },
            "agentNames": names
        } } })
        .to_string(),
    )
}

#[test]
fn a_type_names_stored_members_for_an_agent_and_describe_tells_it() {
    let names = json!({
        "frame": { "x": "position.x", "y": "position.y", "width": "size.width", "height": "size.height", "rotation": "rotation" },
        "kind.start": "kind.a",
        "at": ["kind.p.x", "kind.p.y"],
        "label": "name"
    });
    let schema = Arc::new(schema(names.clone()).unwrap());
    let frame = &schema.types["Element"].agent_names["frame"];
    assert!(matches!(frame, AgentName::Members(members) if members.len() == 5));
    assert_eq!(frame.stored().len(), 5);
    let (replica, ()) =
        Replica::create_with(schema, DocId::new(), ActorId::random(), &Origin::system("open"), |tx| tx.create("Element", Map::new()).map(|_| ()))
            .unwrap();
    assert_eq!(batch::describe(&replica)["types"]["Element"]["agentNames"], names);
}

#[test]
fn an_agent_name_stands_for_stored_members_of_the_type_once() {
    for refused in [
        json!({ "frame": { "x": "nothing.x" } }),
        json!({ "frame": { "x": "rotation.x" } }),
        json!({ "frame": { "x": "position.x", "y": "position.x" } }),
        json!({ "name": "position.x" }),
        json!({ "kind.start": ["position.x"] }),
        json!({ "frame": {} }),
        json!({ "frame": [] }),
        json!({ "frame": 3 }),
    ] {
        assert!(matches!(schema(refused.clone()), Err(KdmError::Schema(_))), "{refused}");
    }
}

/// The precision a stored number keeps (`agentPrecision`): a number or json field, or a member
/// path inside a json field, `f32` or `byte`; model/describe tells it.
#[test]
fn a_type_states_the_precision_its_numbers_keep() {
    let with = |precision: Value| {
        Schema::parse(
            &json!({ "kdm": 1, "kit": "kit.names", "schemaVersion": 1, "root": "Layer", "types": { "Layer": {
                "fields": { "opacity": { "kind": "number", "optional": true }, "blur": { "kind": "json", "optional": true }, "name": { "kind": "string", "optional": true } },
                "agentPrecision": precision
            } } })
            .to_string(),
        )
    };
    let precision = json!({ "opacity": "byte", "blur": "f32", "blur.radius": "f32" });
    let schema = Arc::new(with(precision.clone()).unwrap());
    let (replica, ()) =
        Replica::create_with(schema, DocId::new(), ActorId::random(), &Origin::system("open"), |tx| tx.create("Layer", Map::new()).map(|_| ()))
            .unwrap();
    assert_eq!(batch::describe(&replica)["types"]["Layer"]["agentPrecision"], precision);
    for refused in [json!({ "name": "f32" }), json!({ "opacity.x": "f32" }), json!({ "nothing": "f32" }), json!({ "opacity": "f64" })] {
        assert!(matches!(with(refused.clone()), Err(KdmError::Schema(_))), "{refused}");
    }
}
