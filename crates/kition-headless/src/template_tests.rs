//! `template.instantiate` (`KitTemplates 1.0`, Kit Process Protocol section 5.7) as
//! `kition-kit-server` composes it for a `Headless` backend over a folder host: the fork (TI1), the
//! kit's `instantiate_format` (TI2, TI4, TI5), the attachments and the package (TI3, TA1 to TA7),
//! and one commit to a `create` handle (TI6), nothing written when a step fails.
//!
//! The kit is a card kit whose files are text, then a marker line and the KDM state's content in
//! base64, as kits whose files embed their KDM state keep it; `.cardtpl` is its template format,
//! written as `.card`. Its `instantiate_format` drops the line `MACRO` (reported as
//! `macros_dropped`), writes the time of instantiation on `Created:`, the title on `Title:`, and
//! leaves out `Note:` lines (the comments its files hold) unless they are kept. A card that starts
//! `DAMAGED` does not read (`template_invalid`); one that starts `VERSION 9` is one it cannot write
//! (`template_unsupported`).

use std::collections::BTreeSet;
use std::sync::Arc;

use kition_kit::kdm::{ActorId, DocId, KdmState, Origin as KdmOrigin, Schema};
use kition_kit::template::{InstantiateFormatParams, InstantiatedFormat, Lossy, TemplateError, TemplateProperties};
use kition_kit_server::protocol::{TemplateComments, TemplateInstantiateParams, TemplateInstantiateResult};
use kition_kit_server::template::instantiate;
use kition_package::{Object, Objects, PackRequest, pack, unpack};

use super::*;
use crate::test_support::lent_turn;
use crate::tests::{serve, workspace};

const MARK: &str = "\n%%card-kdm%%\n";

const SCHEMA: &str = r#"{ "kdm": 1, "kit": "kit.cards", "schemaVersion": 1, "root": "Card",
    "types": { "Card": { "fields": { "title": { "kind": "string" } } } } }"#;

const MANIFEST: &str = r#"{
  "id": "kit.cards", "version": "0.1.0",
  "formats": [
    { "id": "card", "extensions": ["card"], "role": "edit" },
    { "id": "cardtpl", "extensions": ["cardtpl"], "role": "edit", "instantiatesAs": "card" }
  ],
  "headless": { "executable": "kit-cards", "protocol": "kition-kit/1", "features": ["file.identity", "template.instantiate"] }
}"#;

fn schema() -> Arc<Schema> {
    Arc::new(Schema::parse(SCHEMA).unwrap())
}

/// Where a card file keeps its KDM state.
pub(super) struct CardFile;

impl EmbeddedKdmState for CardFile {
    fn schema(&self) -> Arc<Schema> {
        schema()
    }
    fn kdm_state(&self, file: &[u8]) -> Result<Option<Vec<u8>>, RpcError> {
        let text = std::str::from_utf8(file).map_err(|_| RpcError::kit(ErrorReason::UnsupportedFormat))?;
        match text.split_once(MARK) {
            None => Ok(None),
            Some((_, encoded)) => base64::decode(encoded.trim()).map(Some).ok_or_else(|| RpcError::kit(ErrorReason::UnsupportedFormat)),
        }
    }
    fn replace(&self, file: &[u8], snapshot: &[u8]) -> Result<Vec<u8>, RpcError> {
        let text = String::from_utf8_lossy(file);
        let body = text.split_once(MARK).map_or(text.as_ref(), |(body, _)| body);
        Ok(format!("{body}{MARK}{}", base64::encode(snapshot)).into_bytes())
    }
}

/// A card's text and, when it has one, its KDM state's id.
fn read_card(bytes: &[u8]) -> (String, Option<DocId>) {
    let identity = FileIdentity::Embedded(Arc::new(CardFile)).identity(bytes).unwrap();
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    (text.split_once(MARK).map_or(text.as_str(), |(body, _)| body).to_owned(), identity)
}

pub(super) fn card_with_state(body: &str) -> Vec<u8> {
    let mut state = KdmState::create(schema(), DocId::new(), ActorId::random()).unwrap();
    state
        .transact(&KdmOrigin::person("person:test"), |tx| {
            let mut fields = Map::new();
            fields.insert("title".into(), "Lease".into());
            tx.create("Card", fields).map(|_| ())
        })
        .unwrap();
    format!("{body}{MARK}{}", base64::encode(&state.content_snapshot().unwrap())).into_bytes()
}

/// A card whose KDM state carries its past: written with its version after `changes` changes
/// ([`KdmState::snapshot`]), where a saved card holds its content only.
pub(super) fn card_with_past(body: &str, changes: usize) -> Vec<u8> {
    let mut state = KdmState::create(schema(), DocId::new(), ActorId::random()).unwrap();
    for change in 0..changes {
        state
            .transact(&KdmOrigin::person("person:test"), |tx| {
                let mut fields = Map::new();
                fields.insert("title".into(), format!("Draft {change}").into());
                tx.create("Card", fields).map(|_| ())
            })
            .unwrap();
    }
    format!("{body}{MARK}{}", base64::encode(&state.snapshot().unwrap())).into_bytes()
}

pub(super) struct Cards;

impl KitDocument for Cards {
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

    fn instantiate_format(bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError> {
        let text = std::str::from_utf8(bytes).map_err(|_| "a card is text".to_owned())?;
        if text.starts_with("DAMAGED") {
            return Err("the card does not read".into());
        }
        if text.starts_with("VERSION 9") {
            return Err(TemplateError::unsupported("a card of version 9 is written by no engine of this kit"));
        }
        let (body, state) = text.split_once(MARK).map_or((text, None), |(body, state)| (body, Some(state)));
        let mut lossy = Vec::new();
        let mut written = TemplateProperties::default();
        let mut lines = Vec::new();
        for line in body.lines() {
            if line == "MACRO" {
                lossy.push(Lossy { code: "macros_dropped".into(), detail: "A card has no place for a macro; it was left out.".into() });
            } else if line.starts_with("Note:") && params.comments.is_drop() {
            } else if line.starts_with("Created:") {
                lines.push(format!("Created: {}", params.now));
            } else if line.starts_with("Title:")
                && let Some(title) = &params.properties.title
            {
                written.title = Some(title.clone());
                lines.push(format!("Title: {title}"));
            } else {
                lines.push(line.to_owned());
            }
        }
        let mut out = lines.join("\n");
        if let Some(state) = state {
            out = format!("{out}{MARK}{state}");
        }
        Ok(InstantiatedFormat {
            bytes: out.into_bytes(),
            format: params.instantiates_as.clone().unwrap_or_else(|| format.to_owned()),
            lossy,
            properties: written,
        })
    }
}

/// A card kit like [`Cards`] whose engine never converts: its template format comes back as itself.
struct Stubborn;

impl KitDocument for Stubborn {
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

fn cards() -> Headless<Cards> {
    Headless::<Cards>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap()).with_file_identity(FileIdentity::Embedded(Arc::new(CardFile)))
}

fn request(folder: &HostFolder, file: &str, target: &str) -> TemplateInstantiateParams {
    TemplateInstantiateParams {
        file: folder.read_only(file).unwrap(),
        target: folder.export(target).unwrap(),
        properties: None,
        comments: None,
        assets: None,
    }
}

fn run<D: KitDocument + Send + 'static>(
    kit: &mut Headless<D>,
    folder: &HostFolder,
    request: TemplateInstantiateParams,
) -> Result<TemplateInstantiateResult, RpcError> {
    instantiate(&folder.host(), kit, "kit.cards", request)
}

pub(super) fn picture(bytes: &[u8]) -> (String, Object) {
    (kition_kit::kdm::asset::sha256_hex(bytes), Object { bytes: bytes.to_vec(), mime: "image/png".into() })
}

fn home_comments() -> Vec<u8> {
    serde_json::to_vec(&json!({
        "format": "kition-comments/1", "role": "home", "file": { "sha256": "0".repeat(64) },
        "threads": [{ "id": "thread:1", "anchor": { "ids": ["card:1"] }, "resolved": false, "comments": [{ "id": "comment:1", "author": "Ada", "body": "Check the rent." }] }]
    }))
    .unwrap()
}

#[test]
fn a_template_that_holds_a_kdm_state_gives_new_documents_that_are_not_it() {
    let _turn = lent_turn();
    let root = workspace("template-fork");
    std::fs::write(root.join("lease.card"), card_with_state("Lease terms")).unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    let first = run(&mut kit, &folder, request(&folder, "lease.card", "one.card")).unwrap();
    run(&mut kit, &folder, request(&folder, "lease.card", "two.card")).unwrap();
    assert_eq!((first.name.as_str(), first.format.as_str(), first.lossy.len()), ("one.card", "card", 0));
    assert!(!first.version.is_empty() && first.properties.is_none());
    assert!(serde_json::to_value(&first).unwrap().get("docId").is_none(), "no id is reported (TP3)");
    let (template_text, template_id) = read_card(&std::fs::read(root.join("lease.card")).unwrap());
    let (one_text, one_id) = read_card(&std::fs::read(root.join("one.card")).unwrap());
    let (two_text, two_id) = read_card(&std::fs::read(root.join("two.card")).unwrap());
    assert_eq!((one_text.as_str(), two_text.as_str()), (template_text.as_str(), template_text.as_str()));
    let ids = BTreeSet::from([template_id.unwrap().to_string(), one_id.unwrap().to_string(), two_id.unwrap().to_string()]);
    assert_eq!(ids.len(), 3, "the template and each new document carry their own internal id (TI1)");
    // A card without a KDM state is unchanged by the fork and gets no id.
    std::fs::write(root.join("plain.card"), "Plain words").unwrap();
    run(&mut kit, &folder, request(&folder, "plain.card", "plain-copy.card")).unwrap();
    assert_eq!(std::fs::read(root.join("plain-copy.card")).unwrap(), b"Plain words");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_template_format_is_written_as_its_document_format_with_its_losses_times_and_properties() {
    let _turn = lent_turn();
    let root = workspace("template-format");
    std::fs::write(root.join("lease.cardtpl"), "Title: Lease\nCreated: 2001-01-01T00:00:00Z\nNote: ask the owner\nMACRO\nTerms").unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    let mut asked = request(&folder, "lease.cardtpl", "flat.card");
    asked.properties = Some(TemplateProperties { author: Some("Ada".into()), title: Some("Flat 4".into()) });
    let made = run(&mut kit, &folder, asked).unwrap();
    assert_eq!(made.format, "card");
    assert_eq!(made.lossy, vec![Lossy { code: "macros_dropped".into(), detail: "A card has no place for a macro; it was left out.".into() }]);
    assert_eq!(made.properties, Some(TemplateProperties { author: None, title: Some("Flat 4".into()) }), "only what the format holds was written");
    let text = std::fs::read_to_string(root.join("flat.card")).unwrap();
    assert!(text.starts_with("Title: Flat 4\nCreated: ") && text.ends_with("\nTerms"), "{text}");
    assert!(!text.contains("2001-01-01") && !text.contains("Note:"), "the time is now and comments are dropped by default (TI4, TI5): {text}");
    let mut kept = request(&folder, "lease.cardtpl", "kept.card");
    kept.comments = Some(TemplateComments::Keep);
    run(&mut kit, &folder, kept).unwrap();
    assert!(std::fs::read_to_string(root.join("kept.card")).unwrap().contains("Note: ask the owner"));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_template_with_attachments_is_written_as_a_package_of_the_objects_it_uses() {
    let _turn = lent_turn();
    let root = workspace("template-assets");
    let (logo, logo_object) = picture(b"logo bytes");
    let (photo, photo_object) = picture(b"photo bytes");
    let absent = "e".repeat(64);
    let body = format!("Letterhead kition-asset:{logo}\nPhoto kition-asset:{photo}\nGone kition-asset:{absent}");
    let template = pack(&PackRequest {
        kit: "kit.cards",
        file_name: "head.cardtpl",
        document: body.as_bytes(),
        comments: None,
        objects: vec![(&logo, &logo_object)],
    })
    .unwrap();
    std::fs::write(root.join("head.cardtpl"), &template).unwrap();
    let extra =
        pack(&PackRequest { kit: "kit.cards", file_name: "values.card", document: b"", comments: None, objects: vec![(&photo, &photo_object)] })
            .unwrap();
    std::fs::write(root.join("values.zip"), &extra).unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    let mut asked = request(&folder, "head.cardtpl", "letter.card");
    asked.assets = Some(folder.read_only("values.zip").unwrap());
    let made = run(&mut kit, &folder, asked).unwrap();
    let copied: Vec<&str> = made.assets.copied.iter().map(|asset| asset.asset.as_str()).collect();
    assert_eq!(copied.len(), 2);
    assert!(copied.contains(&format!("kition-asset:{logo}").as_str()) && copied.contains(&format!("kition-asset:{photo}").as_str()));
    assert_eq!(made.assets.missing.iter().map(|asset| asset.asset.clone()).collect::<Vec<_>>(), vec![format!("kition-asset:{absent}")], "TA4");
    let written = unpack(&std::fs::read(root.join("letter.card")).unwrap()).unwrap().expect("a package (section 7)");
    assert_eq!((written.kit.as_str(), written.file_name.as_str()), ("kit.cards", "letter.card"));
    assert_eq!(written.document, body.as_bytes());
    assert_eq!(written.objects, Objects::from([(logo, logo_object), (photo, photo_object)]));
    assert_eq!(written.comments, None, "no comments part unless kept");
    let _ = std::fs::remove_dir_all(root);
}

/// `assets` gives only its objects (section 7): a comments part of that package that does not
/// read, or a document it lacks, refuses nothing.
#[test]
fn only_the_objects_of_the_assets_package_are_read() {
    let _turn = lent_turn();
    let root = workspace("template-assets-objects");
    let (photo, photo_object) = picture(b"photo bytes");
    std::fs::write(root.join("head.cardtpl"), format!("Photo kition-asset:{photo}")).unwrap();
    let extra = pack(&PackRequest {
        kit: "kit.other",
        file_name: "values.card",
        document: b"",
        comments: Some(b"not a comments part"),
        objects: vec![(&photo, &photo_object)],
    })
    .unwrap();
    assert!(unpack(&extra).is_err(), "the package as a whole does not read");
    std::fs::write(root.join("values.zip"), &extra).unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    let mut asked = request(&folder, "head.cardtpl", "letter.card");
    asked.assets = Some(folder.read_only("values.zip").unwrap());
    let made = run(&mut kit, &folder, asked).unwrap();
    assert_eq!(made.assets.copied.iter().map(|asset| asset.asset.clone()).collect::<Vec<_>>(), vec![format!("kition-asset:{photo}")]);
    assert!(made.assets.missing.is_empty());
    let written = unpack(&std::fs::read(root.join("letter.card")).unwrap()).unwrap().expect("a package");
    assert_eq!(written.objects, Objects::from([(photo, photo_object)]));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_home_comments_part_goes_with_the_new_document_only_when_kept() {
    let _turn = lent_turn();
    let root = workspace("template-comments");
    let part = home_comments();
    let template =
        pack(&PackRequest { kit: "kit.cards", file_name: "note.card", document: b"Words", comments: Some(&part), objects: Vec::new() }).unwrap();
    std::fs::write(root.join("note.card"), &template).unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    run(&mut kit, &folder, request(&folder, "note.card", "dropped.card")).unwrap();
    assert_eq!(std::fs::read(root.join("dropped.card")).unwrap(), b"Words", "drop: the plain file, comments.json not read");
    let mut kept = request(&folder, "note.card", "kept.card");
    kept.comments = Some(TemplateComments::Keep);
    run(&mut kit, &folder, kept).unwrap();
    let written = unpack(&std::fs::read(root.join("kept.card")).unwrap()).unwrap().expect("a package carries the comments part");
    let comments = kition_kit::kdm::comments_part::parse(written.comments.as_deref().unwrap()).unwrap();
    assert_eq!(comments.threads.len(), 1);
    assert_eq!(comments.file.sha256, kition_kit::kdm::asset::sha256_hex(b"Words"), "bound to the new document's bytes");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn with_drop_a_package_comments_part_is_not_read() {
    let _turn = lent_turn();
    let root = workspace("template-unread-comments");
    // `pack` writes the part as given: a damaged one, as another writer could leave it.
    let damaged = pack(&PackRequest {
        kit: "kit.cards",
        file_name: "note.card",
        document: b"Words",
        comments: Some(b"{ not a comments part"),
        objects: Vec::new(),
    })
    .unwrap();
    std::fs::write(root.join("note.card"), &damaged).unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    run(&mut kit, &folder, request(&folder, "note.card", "dropped.card")).unwrap();
    assert_eq!(std::fs::read(root.join("dropped.card")).unwrap(), b"Words", "drop: comments.json is not read, so it refuses nothing");
    let mut kept = request(&folder, "note.card", "kept.card");
    kept.comments = Some(TemplateComments::Keep);
    assert_eq!(run(&mut kit, &folder, kept).unwrap_err().reason(), Some(ErrorReason::TemplateInvalid), "keep: it is read and must read");
    assert!(!root.join("kept.card").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_failed_step_writes_nothing() {
    let _turn = lent_turn();
    let root = workspace("template-fails");
    std::fs::write(root.join("a.txt"), "not a card").unwrap();
    std::fs::write(root.join("bad.card"), "DAMAGED").unwrap();
    std::fs::write(root.join("broken.card"), format!("Words{MARK}not base64 at all")).unwrap();
    std::fs::write(
        root.join("other.card"),
        pack(&PackRequest { kit: "kit.other", file_name: "x.card", document: b"x", comments: None, objects: Vec::new() }).unwrap(),
    )
    .unwrap();
    std::fs::write(root.join("lease.cardtpl"), "Terms").unwrap();
    let mut kit = cards();
    let folder = serve(&mut kit, &root);
    let reason = |error: RpcError| error.reason();
    assert_eq!(run(&mut kit, &folder, request(&folder, "a.txt", "out1.card")).map_err(reason).unwrap_err(), Some(ErrorReason::TemplateUnsupported));
    assert_eq!(run(&mut kit, &folder, request(&folder, "bad.card", "out2.card")).map_err(reason).unwrap_err(), Some(ErrorReason::TemplateInvalid));
    assert_eq!(run(&mut kit, &folder, request(&folder, "broken.card", "out3.card")).map_err(reason).unwrap_err(), Some(ErrorReason::TemplateInvalid));
    assert_eq!(run(&mut kit, &folder, request(&folder, "other.card", "out4.card")).map_err(reason).unwrap_err(), Some(ErrorReason::TemplateInvalid));
    // A file appears at the target meanwhile: the create handle never replaces it (H5).
    let taken = request(&folder, "lease.cardtpl", "taken.card");
    std::fs::write(root.join("taken.card"), "someone else's").unwrap();
    assert!(run(&mut kit, &folder, taken).is_err());
    assert_eq!(std::fs::read(root.join("taken.card")).unwrap(), b"someone else's");
    // An engine that cannot write the template's format says so: template_unsupported, not invalid.
    std::fs::write(root.join("future.card"), "VERSION 9\nTerms").unwrap();
    let error = run(&mut kit, &folder, request(&folder, "future.card", "out6.card")).unwrap_err();
    assert_eq!((error.code, error.reason()), (-32050, Some(ErrorReason::TemplateUnsupported)));
    assert!(error.data.as_ref().unwrap()["detail"].as_str().unwrap().contains("version 9"), "{error:?}");
    assert_eq!(run(&mut kit, &folder, request(&folder, "bad.card", "out7.card")).unwrap_err().code, -32051, "a String error is template_invalid");
    // An engine that answers its template format unconverted makes no document; that is the kit's
    // mistake, not the template's: an internal error naming the wrong answer.
    let mut stubborn =
        Headless::<Stubborn>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap()).with_file_identity(FileIdentity::Embedded(Arc::new(CardFile)));
    let folder = serve(&mut stubborn, &root);
    let error = run(&mut stubborn, &folder, request(&folder, "lease.cardtpl", "out5.card")).unwrap_err();
    assert_eq!((error.code, error.reason()), (RpcError::INTERNAL_ERROR, None));
    assert!(error.message.contains("\"cardtpl\"") && error.message.contains("\"card\""), "{}", error.message);
    for out in ["out1.card", "out2.card", "out3.card", "out4.card", "out5.card", "out6.card", "out7.card"] {
        assert!(!root.join(out).exists(), "{out} was written");
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn only_a_kit_that_lists_the_feature_and_forks_serves_it() {
    let _turn = lent_turn();
    let root = workspace("template-feature");
    std::fs::write(root.join("a.card"), "Words").unwrap();
    let mut manifest: Value = serde_json::from_str(MANIFEST).unwrap();
    manifest["headless"]["features"] = json!(["file.identity"]);
    let unlisted = KitInfo::from_manifest(&manifest.to_string(), &[], &[]).unwrap();
    assert!(!unlisted.templates && unlisted.instantiates == [("cardtpl".to_owned(), "card".to_owned())]);
    let mut kit = Headless::<Cards>::new(unlisted).with_file_identity(FileIdentity::NotEmbedded);
    assert!(kit.template_formats().is_none());
    let folder = serve(&mut kit, &root);
    let error = run(&mut kit, &folder, request(&folder, "a.card", "b.card")).unwrap_err();
    assert_eq!(error.code, RpcError::METHOD_NOT_FOUND);
    let mut without_identity = Headless::<Cards>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    let folder = serve(&mut without_identity, &root);
    assert_eq!(run(&mut without_identity, &folder, request(&folder, "a.card", "c.card")).unwrap_err().code, RpcError::METHOD_NOT_FOUND);
    assert!(!root.join("b.card").exists() && !root.join("c.card").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_target_named_as_another_of_the_formats_is_refused_and_nothing_is_written() {
    let _turn = lent_turn();
    let root = workspace("template-extension");
    // Two formats the kit only views, neither instantiating as another: a new document is written
    // in the source's own format.
    const VIEWED: &str = r#""formats": [
    { "id": "cardweb", "extensions": ["cardhtml"], "role": "view" },
    { "id": "cardsheet", "extensions": ["cardods"], "role": "view" },"#;
    let manifest = MANIFEST.replacen(r#""formats": ["#, VIEWED, 1);
    let mut kit =
        Headless::<Cards>::new(KitInfo::from_manifest(&manifest, &[], &[]).unwrap()).with_file_identity(FileIdentity::Embedded(Arc::new(CardFile)));
    for name in ["page.cardhtml", "numbers.cardods", "lease.cardtpl", "lease.card"] {
        std::fs::write(root.join(name), "Words").unwrap();
    }
    let folder = serve(&mut kit, &root);
    for (file, target) in [("page.cardhtml", "a.card"), ("numbers.cardods", "b.CARD"), ("lease.cardtpl", "c.cardtpl"), ("lease.card", "d.cardods")] {
        let refused = run(&mut kit, &folder, request(&folder, file, target)).unwrap_err();
        assert_eq!(refused.reason(), Some(ErrorReason::TemplateUnsupported), "{file} to {target}: {refused:?}");
        assert!(!root.join(target).exists(), "{target} was written");
    }
    // The written format's own extension, one the kit does not know and none at all stay allowed.
    for (file, target) in [("page.cardhtml", "e.cardhtml"), ("lease.cardtpl", "f.zip"), ("lease.card", "g")] {
        run(&mut kit, &folder, request(&folder, file, target)).unwrap();
        assert!(root.join(target).is_file(), "{target}");
    }
    let _ = std::fs::remove_dir_all(root);
}
