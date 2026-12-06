//! Checks a kit's KDM schema: `cargo run -p kition-kdm --example check-schema -- model/schema.json`.
//!
//! With `--content <content.json>`, also checks a document's content against the schema and the
//! shared types' definitions (KitModel M31), and exits 1 when anything departs from them.

use kition_kdm::conformance::{SharedTypes, validate_content};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (path, content) = match args.as_slice() {
        [path] => (path, None),
        [path, flag, content] if flag == "--content" => (path, Some(content)),
        _ => {
            eprintln!("usage: check-schema <schema.json> [--content <content.json>]");
            std::process::exit(2);
        }
    };
    let outcome = std::fs::read_to_string(path)
        .map_err(|error| error.to_string())
        .and_then(|json| kition_kdm::Schema::parse(&json).map_err(|error| error.to_string()));
    let schema = match outcome {
        Ok(schema) => schema,
        Err(error) => {
            eprintln!("{path}: {error}");
            std::process::exit(1);
        }
    };
    println!("ok: {} schema {} with {} types", schema.kit, schema.schema_version, schema.types.len());
    // KitModel M31: values whose shape the schema does not describe (a report, not a failure).
    let undescribed = schema.undescribed();
    if !undescribed.is_empty() {
        println!("{} values without a described shape (KitModel M31):", undescribed.len());
        for place in undescribed {
            println!("  {place}");
        }
    }
    let shared = match SharedTypes::published() {
        Ok(shared) => shared,
        Err(error) => {
            eprintln!("schemas/shared-types.json: {error}");
            std::process::exit(1);
        }
    };
    let unresolved = shared.unresolved(&schema);
    if !unresolved.is_empty() {
        eprintln!("{path}: {} types the shared types do not define:", unresolved.len());
        for place in &unresolved {
            eprintln!("  {place}");
        }
    }
    let mut failed = !unresolved.is_empty();
    if let Some(content_path) = content {
        let read = std::fs::read_to_string(content_path)
            .map_err(|error| error.to_string())
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).map_err(|error| error.to_string()));
        match read {
            Ok(content) => {
                let violations = validate_content(&schema, &shared, &content);
                if violations.is_empty() {
                    println!("{content_path}: the content conforms");
                } else {
                    println!("{content_path}: {} violations:", violations.len());
                    for violation in &violations {
                        println!("  {violation}");
                    }
                    failed = true;
                }
            }
            Err(error) => {
                eprintln!("{content_path}: {error}");
                failed = true;
            }
        }
    }
    if failed {
        std::process::exit(1);
    }
}
