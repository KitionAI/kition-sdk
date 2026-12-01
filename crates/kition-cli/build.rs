//! Embed just enough of the published kit manifests to explain an absent kit offline.
use std::collections::BTreeMap;
use std::{env, error::Error, fs, path::PathBuf};

use serde::Deserialize;

#[derive(Deserialize)]
struct Manifest {
    formats: Vec<Format>,
}

#[derive(Deserialize)]
struct Format {
    role: String,
    extensions: Vec<String>,
}

fn main() -> Result<(), Box<dyn Error>> {
    let published = "../../published-kits.json";
    println!("cargo:rerun-if-changed={published}");
    let kits: Vec<String> = serde_json::from_slice(&fs::read(published)?)?;
    let mut edits = BTreeMap::new();
    let mut views = BTreeMap::new();
    for kit in kits {
        let path = format!("../kition-kits/tests/fixtures/kits/{kit}.json");
        println!("cargo:rerun-if-changed={path}");
        let manifest: Manifest = serde_json::from_slice(&fs::read(path)?)?;
        for format in manifest.formats {
            let owners = match format.role.as_str() {
                "edit" => &mut edits,
                "view" => &mut views,
                _ => continue,
            };
            for extension in format.extensions {
                owners.entry(extension.to_ascii_lowercase()).or_insert_with(|| kit.clone());
            }
        }
    }
    // A kit that edits the extension takes precedence over a kit that can only view it.
    views.append(&mut edits);
    let entries: Vec<_> = views.into_iter().collect();
    let out = PathBuf::from(env::var("OUT_DIR")?).join("skill_extensions.rs");
    fs::write(out, format!("&{entries:?}"))?;
    Ok(())
}
