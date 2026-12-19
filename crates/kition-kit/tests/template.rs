//! The engine contract member `instantiate_format` (engine rule E23, `KitTemplates 1.0` TF2) as a
//! page calls it: the static `instantiateFormat(bytes, format, params)` that `export_kit_document!`
//! makes runs `kition_kit::template::instantiate_json`, JSON params in, the bytes and the report
//! out. A kit without template formats needs nothing (the bytes as they are); one with them writes
//! the document format and reports what it could not keep; a format other than the one asked for is
//! refused, never handed on as a document.

use kition_kit::template::{
    InstantiateFormatParams, InstantiatedFormat, Lossy, TemplateComments, TemplateError, TemplateProperties, instantiate_json,
};
use kition_kit::{KitCommand, KitDocument};
use serde_json::{Value, json};

macro_rules! document {
    ($name:ident) => {
        struct $name;

        impl $name {
            fn unused() -> String {
                "unused".into()
            }
        }
    };
}

macro_rules! basics {
    () => {
        fn open(_: &str, _: &[u8]) -> Result<Self, String> {
            Err(Self::unused())
        }
        fn create(_: &str, _: u32, _: u32) -> Result<Self, String> {
            Err(Self::unused())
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
        fn render(&self, _: f64, _: f64, _: f64, _: u32, _: u32) -> Result<Vec<u8>, String> {
            Err(Self::unused())
        }
        fn render_area(&self, _: i32, _: i32, _: i32, _: i32, _: u32, _: u32) -> Result<Vec<u8>, String> {
            Err(Self::unused())
        }
        fn execute(&mut self, _: &str, _: Value) -> Result<Value, String> {
            Err(Self::unused())
        }
        fn inspect(&self) -> Result<Value, String> {
            Ok(json!({}))
        }
        fn commands(&self) -> Vec<KitCommand> {
            Vec::new()
        }
        fn save(&self, _: Option<&str>) -> Result<Vec<u8>, String> {
            Err(Self::unused())
        }
        fn mark_saved(&mut self) {}
    };
}

document!(Plain);
impl KitDocument for Plain {
    basics!();
}

// A text kit whose template format `tmpl` is written as `text`: the line `MACRO` cannot be kept
// (reported), `Title:` takes the given title, and `Created:` the time of instantiation.
document!(Letters);
impl KitDocument for Letters {
    basics!();
    fn instantiate_format(bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError> {
        let text = std::str::from_utf8(bytes).map_err(|_| "not text".to_owned())?;
        if format == "tmpl9" {
            return Err(TemplateError::unsupported("a version 9 template is written by no engine of this kit"));
        }
        let mut lossy = Vec::new();
        let mut written = TemplateProperties::default();
        let lines: Vec<String> = text
            .lines()
            .filter_map(|line| {
                if line == "MACRO" {
                    lossy.push(Lossy { code: "macros_dropped".into(), detail: "The macro was left out.".into() });
                    None
                } else if line.starts_with("Title:")
                    && let Some(title) = &params.properties.title
                {
                    written.title = Some(title.clone());
                    Some(format!("Title: {title}"))
                } else if line.starts_with("Created:") {
                    Some(format!("Created: {}", params.now))
                } else if line.starts_with("Note:") && params.comments == TemplateComments::Drop {
                    None
                } else {
                    Some(line.to_owned())
                }
            })
            .collect();
        let format = params.instantiates_as.clone().unwrap_or_else(|| format.to_owned());
        Ok(InstantiatedFormat { bytes: lines.join("\n").into_bytes(), format, lossy, properties: written })
    }
}

fn params(value: Value) -> String {
    value.to_string()
}

#[test]
fn a_kit_without_template_formats_answers_the_bytes_it_was_given() {
    let (bytes, report) = instantiate_json::<Plain>(b"exact bytes", "plain", &params(json!({ "now": "2026-12-19T09:30:00Z" }))).unwrap();
    assert_eq!(bytes, b"exact bytes");
    assert_eq!(serde_json::from_str::<Value>(&report).unwrap(), json!({ "format": "plain", "lossy": [] }));
}

#[test]
fn a_template_format_is_written_as_its_document_format_with_its_losses_and_properties() {
    let template = b"Title: Lease\nCreated: 2020-01-01T00:00:00Z\nNote: check the rent\nMACRO\nBody";
    let asked = json!({ "instantiatesAs": "text", "now": "2026-12-19T09:30:00Z", "properties": { "title": "Flat 4" } });
    let (bytes, report) = instantiate_json::<Letters>(template, "tmpl", &params(asked)).unwrap();
    assert_eq!(String::from_utf8(bytes).unwrap(), "Title: Flat 4\nCreated: 2026-12-19T09:30:00Z\nBody", "comments are dropped by default");
    assert_eq!(
        serde_json::from_str::<Value>(&report).unwrap(),
        json!({ "format": "text", "lossy": [{ "code": "macros_dropped", "detail": "The macro was left out." }], "properties": { "title": "Flat 4" } })
    );
    let kept = json!({ "instantiatesAs": "text", "now": "2026-12-19T09:30:00Z", "comments": "keep" });
    let (bytes, _) = instantiate_json::<Letters>(template, "tmpl", &params(kept)).unwrap();
    assert!(String::from_utf8(bytes).unwrap().contains("Note: check the rent"));
}

#[test]
fn a_format_other_than_the_one_asked_for_is_refused() {
    // The default answers the template's own format; asked for `text`, that is no document.
    let error = instantiate_json::<Plain>(b"x", "tmpl", &params(json!({ "instantiatesAs": "text", "now": "2026-12-19T09:30:00Z" }))).unwrap_err();
    assert!(error.message.contains("not \"text\""), "{error}");
    // The kit's mistake, never the template's: an internal error that names the wrong answer.
    assert_eq!((error.reason, error.code), ("internal_error", -32603));
    assert!(error.message.contains("\"tmpl\""), "{error}");
    let error = instantiate_json::<Plain>(b"x", "plain", "{").unwrap_err();
    assert!(error.message.contains("params do not read"), "{error}");
    assert_eq!((error.reason, error.code), ("invalid_params", -32602));
    let error = instantiate_json::<Plain>(b"x", "plain", &params(json!({ "now": "2026-12-19T09:30:00Z", "comments": "flatten" }))).unwrap_err();
    assert!(error.message.contains("params do not read"), "{error}");
}

#[test]
fn the_engine_says_whether_it_cannot_write_or_cannot_read_the_template() {
    let error = instantiate_json::<Letters>(b"x", "tmpl9", &params(json!({ "instantiatesAs": "text", "now": "2026-12-19T09:30:00Z" }))).unwrap_err();
    assert_eq!((error.reason, error.code), ("template_unsupported", -32050));
    assert!(error.message.contains("version 9"), "{error}");
    // A `String` error (here bytes that are not text) is template_invalid.
    let error =
        instantiate_json::<Letters>(b"\xff", "tmpl", &params(json!({ "instantiatesAs": "text", "now": "2026-12-19T09:30:00Z" }))).unwrap_err();
    assert_eq!((error.reason, error.code), ("template_invalid", -32051));
    assert!(error.message.contains("not text"), "{error}");
    assert_eq!(TemplateError::from("no").reason(), kition_kit_process_protocol::ErrorReason::TemplateInvalid);
}

/// A kit whose files are a header line, a zero byte and the document's KDM state, with comment
/// threads in it: it forks with `session::fork_embedded` and instantiates with
/// `session::instantiate_embedded` (TI5: the comments dropped unless kept).
mod embedded {
    use std::sync::Arc;

    use kition_kit::kdm::comment::{
        COMMENT_THREAD_TYPE, COMMENT_THREAD_TYPE_JSON, COMMENT_TYPE, COMMENT_TYPE_JSON, CommentAnchor, NewComment, add_thread,
    };
    use kition_kit::kdm::{ActorId, DocId, KdmState, Origin, Schema};

    use super::*;

    fn schema() -> Arc<Schema> {
        let text = format!(
            r#"{{ "kdm": 1, "kit": "kit.notes", "schemaVersion": 1, "root": "Page", "types": {{
                "Page": {{ "fields": {{ "title": {{ "kind": "string" }} }} }},
                "CommentThread": {COMMENT_THREAD_TYPE_JSON}, "Comment": {COMMENT_TYPE_JSON} }} }}"#
        );
        Arc::new(Schema::parse(&text).unwrap())
    }

    fn find(file: &[u8]) -> Result<Option<Vec<u8>>, String> {
        if !file.starts_with(b"NOTES") {
            return Err("not a notes file".into());
        }
        Ok(file.iter().position(|byte| *byte == 0).map(|at| file[at + 1..].to_vec()))
    }

    fn replace(file: &[u8], content: &[u8]) -> Result<Vec<u8>, String> {
        let at = file.iter().position(|byte| *byte == 0).unwrap_or(file.len());
        Ok([&file[..at], &[0], content].concat())
    }

    document!(Notes);
    impl KitDocument for Notes {
        basics!();
        fn instantiate_format(bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError> {
            kition_kit::session::instantiate_embedded(bytes, format, params, schema(), find, replace)
        }
        fn fork_file(bytes: &[u8], _format: &str) -> Result<Vec<u8>, String> {
            kition_kit::session::fork_embedded(bytes, schema(), find, replace)
        }
    }

    fn reviewed() -> (Vec<u8>, DocId) {
        let mut kdm_state = KdmState::create(schema(), DocId::new(), ActorId::random()).unwrap();
        kdm_state
            .transact(&Origin::person("person:ann"), |tx| {
                let mut fields = serde_json::Map::new();
                fields.insert("title".into(), "Lease".into());
                let page = tx.create("Page", fields)?;
                let anchor = CommentAnchor { ids: vec![page.to_string()], ..CommentAnchor::default() };
                let note = NewComment { author: "ann".into(), name: None, body: "Replace the name".into(), created: None };
                add_thread(tx, &anchor, &note).map(|_| ())
            })
            .unwrap();
        ([b"NOTES 1\0".as_slice(), &kdm_state.content_snapshot().unwrap()].concat(), kdm_state.doc_id())
    }

    fn loaded(file: &[u8]) -> KdmState {
        KdmState::load(schema(), &find(file).unwrap().unwrap(), ActorId::random()).unwrap()
    }

    #[test]
    fn an_embedded_kdm_state_loses_its_comments_unless_they_are_kept() {
        let (template, id) = reviewed();
        let forked = Notes::fork_file(&template, "notes").unwrap();
        let forked_id = loaded(&forked).doc_id();
        assert_ne!(forked_id, id, "the fork is a new document");

        let (dropped, report) = instantiate_json::<Notes>(&forked, "notes", &params(json!({ "now": "2026-12-19T09:30:00Z" }))).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&report).unwrap(), json!({ "format": "notes", "lossy": [] }));
        let document = loaded(&dropped);
        assert!(document.objects_of_type(COMMENT_THREAD_TYPE).is_empty() && document.objects_of_type(COMMENT_TYPE).is_empty());
        assert_eq!((document.doc_id(), document.objects_of_type("Page").len()), (forked_id, 1), "the same document, its content kept");

        let kept = json!({ "now": "2026-12-19T09:30:00Z", "comments": "keep" });
        let (kept, _) = instantiate_json::<Notes>(&forked, "notes", &params(kept)).unwrap();
        assert_eq!(kept, forked, "with keep the document is the fork");

        // A file without a KDM state, and one that holds no comment, come back as they were.
        let (plain, _) = instantiate_json::<Notes>(b"NOTES 1", "notes", &params(json!({ "now": "2026-12-19T09:30:00Z" }))).unwrap();
        assert_eq!(plain, b"NOTES 1");
        let session = kition_kit::session::drop_embedded_comments(&dropped, schema(), find, replace).unwrap();
        assert_eq!(session, dropped);
    }

    #[test]
    fn a_template_format_or_a_damaged_file_is_refused() {
        let asked = json!({ "instantiatesAs": "notes", "now": "2026-12-19T09:30:00Z" });
        let error = instantiate_json::<Notes>(b"NOTES 1", "notestpl", &params(asked)).unwrap_err();
        assert_eq!((error.reason, error.code), ("template_unsupported", -32050));
        let error = instantiate_json::<Notes>(b"NOTES 1\0not KDM", "notes", &params(json!({ "now": "2026-12-19T09:30:00Z" }))).unwrap_err();
        assert_eq!((error.reason, error.code), ("template_invalid", -32051));
        let error = instantiate_json::<Notes>(b"other", "notes", &params(json!({ "now": "2026-12-19T09:30:00Z" }))).unwrap_err();
        assert_eq!(error.reason, "template_invalid");
    }
}
