//! `schema::refuse_call`, the typed call check a kit's binding applies on the editor path: for an
//! agent's or the system's call the headless gate's check (unknown keys, then each value against
//! its declared type); for a person's call exactly `refuse_unknown`.
use kition_kit::schema::{self, CALL_CHECKED_ORIGINS, CallRefusal, parse_refusal, refuse_call, refuse_unknown};
use serde_json::{Value, json};

fn text_wrap() -> Value {
    json!({
        "id": { "type": "string", "required": true },
        "mode": { "type": "string", "enum": ["none", "box", "contour"] },
        "offset": { "oneOf": [
            { "type": "number" },
            { "type": "object", "additionalProperties": false, "properties": {
                "top": { "type": "number" }, "right": { "type": "number" }, "bottom": { "type": "number" }, "left": { "type": "number" }
            } }
        ] }
    })
}

#[test]
fn an_agents_array_where_an_object_is_declared_is_refused_with_its_errors() {
    let params = json!({ "id": "frame:1", "offset": [12, 0, 12, 0] });
    let error = refuse_call("object.textWrap", &text_wrap(), &params, "agent").unwrap_err();
    let (message, errors) = parse_refusal(&error).expect("a refusal with data.errors");
    assert!(message.contains("`offset`") && message.contains("got"), "{message}");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].path, "/offset");
    assert!(errors[0].expected.contains("a number") && errors[0].expected.contains("object"), "{}", errors[0].expected);
    let error = refuse_call("object.textWrap", &text_wrap(), &json!({ "id": "frame:1", "mode": "square" }), "system").unwrap_err();
    assert_eq!(parse_refusal(&error).expect("a refusal").1[0].path, "/mode");
    let error = refuse_call("object.textWrap", &text_wrap(), &json!({ "id": "frame:1", "offset": { "top": 1, "inset": 2 } }), "agent").unwrap_err();
    assert_eq!(parse_refusal(&error).expect("a refusal").1[0].path, "/offset");
}

#[test]
fn an_unknown_key_is_refused_in_refuse_unknowns_words_for_every_origin() {
    let params = json!({ "id": "frame:1", "offst": 12 });
    let words = refuse_unknown("object.textWrap", &text_wrap(), &params).unwrap_err();
    for origin in ["agent", "system", "person", "extension"] {
        assert_eq!(refuse_call("object.textWrap", &text_wrap(), &params, origin), Err(words.clone()), "{origin}");
    }
}

#[test]
fn a_persons_call_is_checked_as_refuse_unknown_checks_it() {
    for params in [json!({ "id": "frame:1", "offset": [12, 0, 12, 0] }), json!({ "id": "frame:1", "mode": "square" }), json!({ "offset": 1 })] {
        for origin in ["person", "extension", "import"] {
            assert_eq!(refuse_call("object.textWrap", &text_wrap(), &params, origin), refuse_unknown("object.textWrap", &text_wrap(), &params));
        }
    }
    let fine = json!({ "id": "frame:1", "mode": "box", "offset": { "top": 12, "bottom": 12 } });
    for origin in ["agent", "system", "person"] {
        assert_eq!(refuse_call("object.textWrap", &text_wrap(), &fine, origin), Ok(()));
    }
}

#[test]
fn a_missing_required_key_is_named() {
    let error = refuse_call("object.textWrap", &text_wrap(), &json!({ "mode": "box" }), "agent").unwrap_err();
    let (message, errors) = parse_refusal(&error).expect("a refusal");
    assert!(message.contains("`id` is required"), "{message}");
    assert_eq!(errors[0].path, "/id");
}

#[test]
fn the_gate_and_the_binding_share_one_check() {
    let params = json!({ "id": "frame:1", "offset": [12, 0, 12, 0] });
    let Some(CallRefusal::Params(errors)) = schema::call_refusal("object.textWrap", &text_wrap(), &params, false, &[], None) else {
        panic!("the typed check refuses the tuple")
    };
    assert_eq!(refuse_call("object.textWrap", &text_wrap(), &params, "agent"), Err(schema::refusal(&errors)));
    // An open top level takes any key, and still checks the declared ones.
    assert_eq!(schema::call_refusal("object.textWrap", &text_wrap(), &json!({ "id": "frame:1", "other": 1 }), true, &[], None), None);
}

#[test]
fn the_call_check_and_the_model_check_switch_on_the_same_origins() {
    use kition_kit::kdm::OriginKind;
    for kind in [OriginKind::Person, OriginKind::Agent, OriginKind::Extension, OriginKind::Import, OriginKind::System] {
        assert_eq!(CALL_CHECKED_ORIGINS.contains(&kind.as_str()), kition_kit::kdm::batch::checks_value_shapes(kind), "{}", kind.as_str());
    }
}
