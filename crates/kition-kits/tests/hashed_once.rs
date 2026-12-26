//! How often a run on a file reads it whole for its hash. The history of versions, the check of a
//! failed save, the comments beside the file and the store's record of it all ask what the file holds:
//! what its kit read and what a save wrote is known from the bytes as they passed.
//!
//! The count is the process's, so this is the only test here. The kit is the mock through a shell
//! script, so it runs on Unix.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;

use kition_document_store::{DocumentStore, files_hashed};
use kition_kits::{KitDefinition, KitManager};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[path = "support/binary.rs"]
mod binary;

const FILE: &str = "Plan.example";

#[tokio::test]
async fn a_run_that_saves_reads_the_file_for_its_hash_once_at_most() {
    let mut manifest: Value = serde_json::from_str(include_str!("support/example.json")).unwrap();
    manifest["collaboration"] = json!({ "comments": { "home": [".example"] } });
    let kit = KitDefinition::from_manifest(&manifest).unwrap_or_else(|error| panic!("{error}"));
    let mock = binary::mock_binary().expect("build kition-kit-mock first (cargo build -p kition-kit-mock)");
    let bin = tempfile::tempdir().unwrap();
    let executable = bin.path().join("kition-example");
    let env = "KITION_KIT_MOCK_AS=kit.example:example KITION_KIT_MOCK_VERSION=0.1.0 KITION_KIT_MOCK_KDM_STATE=full KITION_KIT_MOCK_THREADS=1";
    std::fs::write(&executable, format!("#!/bin/sh\n{env} exec '{}' \"$@\"\n", mock.display())).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(workspace.path()).unwrap();
    std::fs::write(root.join(FILE), "plan").unwrap();
    let kits = KitManager::new(Some(root.clone()), vec![(kit, Some(executable))]);

    let run = async |text: &str| {
        let steps = json!([{ "command": "text.append", "params": { "text": text } }, { "command": "comment.add", "params": { "body": text } }]);
        let before = files_hashed();
        let answer = kition_kits::tools::call(&kits, "example_run", &json!({ "path": FILE, "steps": steps })).await.expect("a kit tool");
        let answer = answer.unwrap_or_else(|failed| panic!("{}", failed.structured())).output;
        assert_eq!(answer["saved"], true, "{answer}");
        files_hashed() - before
    };
    // What the comments beside the file say they are of, and the bytes it holds.
    let recorded = || {
        let store = DocumentStore::new(&root);
        let data = store.read_data(&store.file_id(FILE).unwrap().unwrap()).unwrap();
        let comments: Value = serde_json::from_slice(data.comments().expect("the comments are kept")).unwrap();
        (comments["file"]["sha256"].clone(), json!(hex::encode(Sha256::digest(std::fs::read(root.join(FILE)).unwrap()))))
    };

    // The person's own file is kept before the first save, and its copy is read back.
    assert_eq!(run(" one").await, 1);
    let (stored, there) = recorded();
    assert_eq!(stored, there);
    // From then on the file is Kition's.
    assert_eq!(run(" two").await, 0);
    let (stored, there) = recorded();
    assert_eq!(stored, there);
    assert_eq!(std::fs::read_to_string(root.join(FILE)).unwrap(), "plan one two");
    kits.shutdown().await;
}
