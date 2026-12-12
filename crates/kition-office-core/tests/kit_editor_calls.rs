//! What the shared drawing and chart controls of `@kition/kit-editor` send is what office-core
//! takes. `kit-editor-calls.json` is every call those controls send to the shared drawing
//! commands; kit-editor's test `sharedControlCalls.test.tsx` checks that the list is exactly what
//! they send, and this test that each one parses. A control left on a renamed parameter (`id`
//! for `ids`, a gradient stop's `pos` for `position`) fails here instead of doing nothing for the
//! person who clicks it.

use kition_office_core::ops::DrawingOp;
use serde_json::Value;

#[test]
fn every_call_of_the_shared_controls_parses() {
    let text = include_str!("kit-editor-calls.json");
    let calls: Vec<Value> = serde_json::from_str(text).expect("kit-editor-calls.json is a list of calls");
    assert!(calls.len() > 50, "the list holds the controls' calls, not {}", calls.len());
    for call in &calls {
        let command = call["command"].as_str().expect("a call names its command");
        if let Err(error) = DrawingOp::parse(command, &call["params"]) {
            panic!("{command} {} is refused: {}: {}", call["params"], error.code, error.message);
        }
    }
}

#[test]
fn a_gradient_stop_refused_names_the_position_member() {
    let refused = DrawingOp::parse(
        "drawing.format",
        &serde_json::json!({ "ids": ["7"], "fill": { "gradient": { "stops": [{ "pos": 0, "color": { "rgb": "#204080" } }, { "pos": 1, "color": { "rgb": "#FFFFFF" } }] } } }),
    );
    let error = refused.err().expect("a stop without `position` is refused");
    assert!(error.message.contains("{position, color}"), "{}", error.message);
    assert!(!error.message.contains("{pos,"), "{}", error.message);
}
