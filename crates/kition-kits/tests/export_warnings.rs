//! `<prefix>_export` of a kit whose export command answers `warnings`, what the file does not hold
//! (Kition Motion's Lottie export of an expression). The open editor answers here, so no kit
//! executable is needed.
//!
//! Case: `regressions/issue-export-warnings-dropped`.

use base64::Engine as _;
use kition_kits::tools;
use kition_kits::{KitDefinition, KitManager};
use serde_json::{Value, json};

/// A kit that exports json through `file.export`.
fn kit() -> &'static KitDefinition {
    let manifest = json!({
        "khp": "1.0", "id": "kit.expwarn", "name": "Kition expwarn", "version": "0.0.0",
        "formats": [{ "id": "expwarn", "extensions": ["expwarn"], "role": "edit" }],
        "exports": [{ "extension": "json" }],
        "agent": { "prefix": "expwarn", "tools": "document", "export": { "command": "file.export", "data": "data", "params": {} } },
        "headless": { "executable": "kition-kit-mock", "protocol": "kition-kit/1" }
    });
    KitDefinition::from_manifest(&manifest).unwrap_or_else(|error| panic!("{error}"))
}

/// The open editor of `Anim.expwarn`: `run` answers the file, with the `warnings` and `note` the
/// call's parameters name.
fn editor(kits: &KitManager) {
    let bridge = kits.bridge().clone();
    let (session, mut rx) = bridge.connect();
    let document = json!({ "path": "Anim.expwarn", "kit": "kit.expwarn", "dirty": true, "revision": 1, "capabilities": [] });
    tokio::spawn(async move {
        while let Some(message) = rx.recv().await {
            let Some(id) = message["id"].as_u64() else { continue };
            let params = &message["params"]["arguments"]["steps"][0]["params"];
            let mut reply = match message["method"].as_str() {
                Some("kit/documents") => json!({ "result": { "documents": [document] } }),
                _ => {
                    let mut result = json!({ "data": base64::engine::general_purpose::STANDARD.encode("{}") });
                    for said in ["warnings", "note"] {
                        if !params[said].is_null() {
                            result[said] = params[said].clone();
                        }
                    }
                    json!({ "result": { "completed": [{ "command": "file.export", "changed": false, "result": result }], "saved": false } })
                }
            };
            reply["jsonrpc"] = json!("2.0");
            reply["id"] = json!(id);
            let _ = bridge.receive(session, &reply);
        }
    });
}

/// The answer and the text of an export with `options`.
async fn export(kits: &KitManager, options: Value) -> (Value, String) {
    let input = json!({ "path": "Anim.expwarn", "to": "out/anim.json", "options": options });
    match tools::call(kits, "expwarn_export", &input).await {
        Some(Ok(answer)) => (answer.output, answer.summary),
        Some(Err(error)) => panic!("{}", error.structured()),
        None => panic!("expwarn_export is not a kit tool"),
    }
}

#[tokio::test]
async fn an_exports_warnings_reach_the_agent() {
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("Anim.expwarn"), "anim").unwrap();
    let kits = KitManager::new(Some(workspace.path().canonicalize().unwrap()), vec![(kit(), None)]);
    editor(&kits);

    let lost = ["expression not exported", "Audio layers are not in a Lottie file."];
    let (answer, text) = export(&kits, json!({ "warnings": lost })).await;
    assert_eq!(answer["warnings"], json!(lost), "{answer}");
    assert!(text.ends_with(" Warnings: expression not exported; Audio layers are not in a Lottie file."), "{text}");

    let (answer, text) = export(&kits, json!({ "warnings": ["expression not exported"], "note": "The sheet is empty." })).await;
    assert_eq!((&answer["note"], &answer["warnings"]), (&json!("The sheet is empty."), &json!(["expression not exported"])), "{answer}");
    assert!(text.ends_with(" The sheet is empty. Warnings: expression not exported."), "{text}");

    // A kit that lost nothing adds nothing, whether it says so with an empty list or not at all.
    for options in [json!({ "warnings": [] }), json!({})] {
        let (answer, text) = export(&kits, options).await;
        assert!(answer.get("warnings").is_none() && !text.contains("Warnings"), "{answer} {text}");
    }
    kits.shutdown().await;
}
