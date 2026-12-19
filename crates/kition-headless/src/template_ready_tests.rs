//! The template conformance check (`template_ready`) on two kit sides: in process on the card kit of
//! `template_tests` (files that embed their KDM state, a template format, comments in the file as
//! `Note:` lines, Markdown kept as it is), and on the mock kit's executable, which answers
//! `template.instantiate` with code of its own. Each passes with samples that say the truth, and
//! each wrong declaration or rule broken is named.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::*;
use crate::template_ready::{Template, TemplateProbe, check, check_executable};
use crate::template_tests::{CardFile, Cards, card_with_state, picture};
use crate::test_support::lent_turn;

/// The card kit's manifest with Markdown beside its own formats.
const MANIFEST: &str = r#"{
  "id": "kit.cards", "version": "0.1.0",
  "formats": [
    { "id": "card", "extensions": ["card"], "role": "edit" },
    { "id": "cardtpl", "extensions": ["cardtpl"], "role": "edit", "instantiatesAs": "card" },
    { "id": "markdown", "extensions": ["md"], "role": "edit" }
  ],
  "headless": { "executable": "kit-cards", "protocol": "kition-kit/1", "features": ["file.identity", "template.instantiate"] }
}"#;

/// A card's comments are its `Note:` lines, its past its `Past:` lines.
struct CardProbe;

impl TemplateProbe for CardProbe {
    fn comments(&self, file: &[u8], _format: &str) -> Result<usize, String> {
        Ok(String::from_utf8_lossy(file).lines().filter(|line| line.starts_with("Note:")).count())
    }
    fn history(&self, file: &[u8], _format: &str) -> Result<usize, String> {
        Ok(String::from_utf8_lossy(file).lines().filter(|line| line.starts_with("Past:")).count())
    }
}

fn cards() -> Headless<Cards> {
    Headless::<Cards>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap()).with_file_identity(FileIdentity::Embedded(Arc::new(CardFile)))
}

fn samples() -> Vec<Template> {
    let (logo, logo_object) = picture(b"logo bytes");
    let (photo, photo_object) = picture(b"photo bytes");
    vec![
        Template::new("lease.card", card_with_state("Lease terms")),
        Template::new("plain.card", "Plain words"),
        Template::new("lease.cardtpl", "Title: Lease\nCreated: 2001-01-01T00:00:00Z\nNote: ask the owner\nMACRO\nTerms")
            .comments(1)
            .lossy(&["macros_dropped"]),
        Template::new("head.cardtpl", format!("Letterhead kition-asset:{logo}\nPhoto kition-asset:{photo}"))
            .objects([(logo, logo_object), (photo, photo_object)]),
        Template::new("notes.md", "# Notes"),
    ]
}

#[test]
fn a_kit_that_follows_the_rules_passes() {
    let _turn = lent_turn();
    check(MANIFEST, &samples(), &CardProbe, cards).unwrap();
}

#[test]
fn every_rule_broken_and_every_wrong_declaration_is_named() {
    let _turn = lent_turn();
    let templates = vec![
        // The losses and the comments declared wrong.
        Template::new("lease.cardtpl", "Note: ask\nMACRO\nTerms"),
        // A past the card kit keeps (TI4).
        Template::new("past.card", "Past: the first draft\nWords").history(1),
        // Markdown the format function rewrites.
        Template::new("dated.md", "Created: 2001-01-01T00:00:00Z"),
    ];
    let failures = check(MANIFEST, &templates, &CardProbe, cards).unwrap_err();
    let named = |start: &str, holds: &str| failures.iter().any(|failure| failure.starts_with(start) && failure.contains(holds));
    assert!(named("formats: lease.cardtpl reported the losses", "macros_dropped"), "{failures:#?}");
    assert!(named("past: the probe counts 1 comments in lease.cardtpl", "declares 0"), "{failures:#?}");
    assert!(named("past: the document made from past.card keeps 1 of its past", "TI4"), "{failures:#?}");
    assert!(named("standard: the document made from dated.md", "byte for byte"), "{failures:#?}");
    assert!(named("ids: the kit's files keep a KDM state", "TI1"), "{failures:#?}");
    assert_eq!(failures.len(), 5, "{failures:#?}");

    // A template format without a sample, and a sample that refers to attachments it does not give.
    let refers = Template::new("x.card", format!("kition-asset:{}", "a".repeat(64)));
    let failures = check(MANIFEST, &[refers, Template::new("lease.card", card_with_state("Terms"))], &CardProbe, cards).unwrap_err();
    assert!(failures.iter().any(|failure| failure.starts_with("formats: no sample of cardtpl")), "{failures:#?}");
    assert!(failures.iter().any(|failure| failure.starts_with("setup: x.card refers to attachments")), "{failures:#?}");

    // A kit that does not serve the request.
    let mut manifest: Value = serde_json::from_str(MANIFEST).unwrap();
    manifest["headless"]["features"] = json!(["file.identity"]);
    let manifest = manifest.to_string();
    let unlisted = || Headless::<Cards>::new(KitInfo::from_manifest(&manifest, &[], &[]).unwrap());
    let failures = check(&manifest, &samples(), &CardProbe, unlisted).unwrap_err();
    assert!(failures[0].starts_with("the kit does not serve template.instantiate"), "{failures:#?}");
}

/// The mock's own `template.instantiate`, through its executable (`check_executable`), with files
/// that keep their KDM state.
#[test]
fn the_mock_kit_passes_through_its_executable() {
    let _turn = lent_turn();
    let Some(mock) = crate::test_support::workspace_binary("kition-kit-mock") else {
        eprintln!("skipped: build kition-kit-mock first (cargo build -p kition-kit-mock)");
        return;
    };
    let env = [("KITION_KIT_MOCK_TEMPLATES", "1"), ("KITION_KIT_MOCK_FILE_KDM_STATE", "1")];
    let manifest = r#"{
      "id": "kit.mock", "version": "0.0.0",
      "formats": [
        { "id": "mock.text", "extensions": ["mocktext"], "role": "edit" },
        { "id": "mock.template", "extensions": ["mocktpl"], "role": "edit", "instantiatesAs": "mock.text" }
      ],
      "headless": { "executable": "kition-kit-mock", "protocol": "kition-kit/1", "features": ["file.identity", "template.instantiate"] }
    }"#;
    let lease = mock_file_with_kdm_state(&mock, &env, "Lease terms");
    let (logo, logo_object) = picture(b"logo");
    let templates = [
        Template::new("lease.mocktext", lease),
        Template::new("plain.mocktext", "Plain words"),
        Template::new("terms.mocktpl", "Terms\nMACRO\nEnd").lossy(&["macros_dropped"]),
        Template::new("head.mocktpl", format!("Head kition-asset:{logo}")).objects([(logo, logo_object)]),
    ];
    check_executable(&mock, &env, manifest, &templates, &()).unwrap();

    // The same kit declared with a loss it does not report.
    let wrong = [Template::new("plain.mocktext", "Plain words").lossy(&["fonts_replaced"]), Template::new("terms.mocktpl", "Terms").lossy(&[])];
    let failures = check_executable(&mock, &env, manifest, &wrong, &()).unwrap_err();
    assert_eq!(failures.len(), 1, "{failures:#?}");
    assert!(failures[0].starts_with("formats: plain.mocktext reported the losses {}"), "{failures:#?}");
}

/// A mock document saved by the mock with its KDM state in the file.
fn mock_file_with_kdm_state(mock: &std::path::Path, env: &[(&str, &str)], text: &str) -> Vec<u8> {
    use kition_kit_host::{HeadlessKit, LaunchOptions};
    const LIMIT: Duration = Duration::from_secs(20);
    let dir = std::env::temp_dir().join(format!("kition-template-ready-mock-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let dir = std::fs::canonicalize(dir).unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    let bytes = runtime.block_on(async {
        let mut options = LaunchOptions::new(mock);
        options.workspace = Some(dir.clone());
        options.env.extend(env.iter().map(|(name, value)| ((*name).into(), (*value).into())));
        let kit = HeadlessKit::launch(options).await.unwrap();
        let state = kit.create("a.mocktext", "mock.text", LIMIT).await.unwrap();
        let document = state["documentId"].clone();
        let ops = json!([{ "op": "text.insert", "target": "root", "field": "text", "index": 0, "text": text }]);
        let origin = json!({ "kind": "person", "principal": "person:test" });
        kit.request("model.batch", json!({ "documentId": document, "ops": ops, "origin": origin }), LIMIT).await.unwrap();
        kit.request("file.save", json!({ "documentId": document }), LIMIT).await.unwrap();
        kit.shutdown(Duration::from_secs(5)).await;
        std::fs::read(dir.join("a.mocktext")).unwrap()
    });
    let _ = std::fs::remove_dir_all(dir);
    bytes
}
