//! The template conformance check (`template_ready`) on two kit sides: in process on the card kit of
//! `template_tests` (files that embed their KDM state, a template format, comments in the file as
//! `Note:` lines, Markdown kept as it is), and on the mock kit's executable, which answers
//! `template.instantiate` with code of its own. Each passes with samples that say the truth, and
//! each wrong declaration or rule broken is named.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::*;
use kition_kit::template::{InstantiateFormatParams, InstantiatedFormat, TemplateError};

use crate::template_ready::{Page, Template, TemplateProbe, check, check_executable, check_with_page, kdm_history};
use crate::template_tests::{CardFile, Cards, card_with_past, card_with_state, picture};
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

/// The card kit's probe that also counts the past its KDM state carries ([`kdm_history`]).
struct KdmCardProbe;

impl TemplateProbe for KdmCardProbe {
    fn comments(&self, file: &[u8], format: &str) -> Result<usize, String> {
        CardProbe.comments(file, format)
    }
    fn history(&self, file: &[u8], format: &str) -> Result<usize, String> {
        Ok(CardProbe.history(file, format)? + kdm_history(&CardFile, file)?)
    }
}

/// TI4 made visible: a sample whose KDM state carries three changes declares them, the probe counts
/// them on the template, and the documents made from it count none; a probe that does not see the
/// past, and a page step that keeps it, are each named.
#[test]
fn a_past_the_kdm_state_carries_is_declared_and_never_carried() {
    let _turn = lent_turn();
    let drafted = card_with_past("Drafted terms", 3);
    assert_eq!(kdm_history(&CardFile, &drafted), Ok(3));
    assert_eq!(kdm_history(&CardFile, &card_with_state("Terms")), Ok(0), "a card saved as content counts none");
    assert_eq!(kdm_history(&CardFile, b"Plain words"), Ok(0));
    let mut templates = samples();
    templates.push(Template::new("drafted.card", drafted.clone()).history(3));
    check(MANIFEST, &templates, &KdmCardProbe, cards).unwrap();
    check_with_page(MANIFEST, &templates, &KdmCardProbe, Page::new(card_fork, Cards::instantiate_format), cards).unwrap();

    // A probe that does not count the KDM state's past: the declaration is checked on the template.
    let failures = check(MANIFEST, &templates, &CardProbe, cards).unwrap_err();
    assert_eq!(failures, ["past: the probe counts 0 history in drafted.card, and the sample declares 3"], "{failures:#?}");

    // A page whose fork keeps the template's bytes keeps its past too (TI4).
    let failures = check_with_page(MANIFEST, &templates, &KdmCardProbe, Page::of::<Cards>(), cards).unwrap_err();
    assert!(
        failures.iter().any(|failure| failure == "page: the document instantiate_format made from drafted.card keeps 3 of its past (TI4)"),
        "{failures:#?}"
    );
}

/// The card kit's page fork: its KDM state copied under a new id through the container functions
/// of its headless file identity, as `session::fork_embedded` runs it.
fn card_fork(bytes: &[u8], _format: &str) -> Result<Vec<u8>, String> {
    kition_kit::session::fork_embedded(bytes, CardFile.schema(), |file| CardFile.kdm_state(file), |file, content| CardFile.replace(file, content))
}

/// A page fork that writes a card of its own: a new id, but not the template's content.
fn card_fork_anew(bytes: &[u8], _format: &str) -> Result<Vec<u8>, String> {
    let text = String::from_utf8_lossy(bytes);
    Ok(match text.split_once("\n%%card-kdm%%\n") {
        Some((body, _)) => card_with_state(body),
        None => bytes.to_vec(),
    })
}

/// A format function that writes the template's format and keeps everything: no conversion, no
/// loss reported, the comments kept with `drop`.
fn keeps_everything(bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError> {
    Ok(InstantiatedFormat::unchanged(bytes, params.instantiates_as.as_deref().unwrap_or(format)))
}

#[test]
fn the_page_forks_and_instantiates_as_headless_does() {
    let _turn = lent_turn();
    check_with_page(MANIFEST, &samples(), &CardProbe, Page::new(card_fork, Cards::instantiate_format), cards).unwrap();

    // The engine's default fork_file (the bytes unchanged) on files that embed a KDM state.
    let failures = check_with_page(MANIFEST, &samples(), &CardProbe, Page::of::<Cards>(), cards).unwrap_err();
    assert_eq!(failures, ["page: fork_file of lease.card keeps the template's internal id (TI1)"], "{failures:#?}");

    // A fork under a new id that does not hold the template's content.
    let failures = check_with_page(MANIFEST, &samples(), &CardProbe, Page::new(card_fork_anew, Cards::instantiate_format), cards).unwrap_err();
    assert!(
        failures.iter().any(|failure| failure.starts_with("page: fork_file of lease.card holds other content than the headless fork")),
        "{failures:#?}"
    );
    assert!(failures.iter().all(|failure| failure.starts_with("page: ")), "{failures:#?}");

    // A format function that keeps the comments with `drop` and reports no loss.
    let failures = check_with_page(MANIFEST, &samples(), &CardProbe, Page::new(card_fork, keeps_everything), cards).unwrap_err();
    let named = |start: &str, holds: &str| failures.iter().any(|failure| failure.starts_with(start) && failure.contains(holds));
    assert!(named("page: the document instantiate_format made from lease.cardtpl with comments: \"drop\" holds 1 comments", "TI5"), "{failures:#?}");
    assert!(named("page: instantiate_format reported the losses {} for lease.cardtpl", "TF3"), "{failures:#?}");
    assert!(failures.iter().all(|failure| failure.starts_with("page: ")), "{failures:#?}");
}

/// A kit whose files are ZIP containers that carry their attachments inside (`assets/<hash>`),
/// with no KDM state in them.
struct Bundles;

impl KitDocument for Bundles {
    fn open(_: &str, _: &[u8]) -> Result<Self, String> {
        Ok(Self)
    }
    fn create(_: &str, _: u32, _: u32) -> Result<Self, String> {
        Ok(Self)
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
    fn render(&self, _: f64, _: f64, _: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn render_area(&self, _: i32, _: i32, _: i32, _: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn execute(&mut self, command: &str, _: Value) -> Result<Value, String> {
        Err(format!("unknown command {command}"))
    }
    fn inspect(&self) -> Result<Value, String> {
        Ok(json!({}))
    }
    fn commands(&self) -> Vec<KitCommand> {
        Vec::new()
    }
    fn save(&self, _: Option<&str>) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
    fn mark_saved(&mut self) {}
}

fn bundle(entries: &[(&str, &[u8])]) -> Vec<u8> {
    use std::io::Write as _;
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

#[test]
fn a_file_that_carries_its_attachments_inside_needs_no_objects() {
    let _turn = lent_turn();
    const BUNDLES: &str = r#"{
      "id": "kit.bundles", "version": "0.1.0",
      "formats": [{ "id": "bundle", "extensions": ["bundle"], "role": "edit" }],
      "headless": { "executable": "kit-bundles", "protocol": "kition-kit/1", "features": ["file.identity", "template.instantiate"] }
    }"#;
    let kit = || Headless::<Bundles>::new(KitInfo::from_manifest(BUNDLES, &[], &[]).unwrap()).with_file_identity(FileIdentity::NotEmbedded);
    let (hash, object) = picture(b"tile bytes");
    let content = format!("{{\"tile\":\"kition-asset:{hash}\"}}");
    let inside = bundle(&[("content.json", content.as_bytes()), (&format!("assets/{hash}"), &object.bytes)]);
    check(BUNDLES, &[Template::new("tiled.bundle", inside)], &(), kit).unwrap();

    // The control: the same file without the attachment's entry still has to give its objects.
    let without = bundle(&[("content.json", content.as_bytes())]);
    let failures = check(BUNDLES, &[Template::new("tiled.bundle", without)], &(), kit).unwrap_err();
    assert!(failures.iter().any(|failure| failure.starts_with("setup: tiled.bundle refers to attachments")), "{failures:#?}");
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
