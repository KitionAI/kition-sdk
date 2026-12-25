//! How often the host reads a whole document around a call, against the mock kit's images
//! (`KITION_KIT_MOCK_PARTS=stack`, whose types declare derived values): the history checkpoint and
//! the derived values' checkpoint share one read. A read takes seconds on a large document.
//! The mock kit writes a line to `KITION_KIT_MOCK_READS` for each.
//!
//! The mock kit executable is built with the workspace (`cargo build -p kition-kit-mock`); when
//! it is missing locally, the test says so and passes. CI requires it.
#![cfg(unix)]

use std::path::{Path, PathBuf};

use kition_kits::{KitDefinition, KitManager, tools};
use serde_json::{Value, json};

fn kit() -> &'static KitDefinition {
    let manifest = json!({
        "khp": "1.0", "id": "kit.reads", "name": "Kition Reads", "version": "0.1.0",
        "formats": [{ "id": "reads", "extensions": ["reads"], "role": "edit" }],
        "agent": { "prefix": "reads", "tools": "document" },
        "headless": { "executable": "kition-kit-mock", "protocol": "kition-kit/1" }
    });
    KitDefinition::from_manifest(&manifest).unwrap_or_else(|error| panic!("{error}"))
}

#[path = "support/binary.rs"]
mod binary;
use binary::mock_binary;

fn launcher(dir: &Path, mock: &Path, reads: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join("kition-reads-mock.sh");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\nKITION_KIT_MOCK_AS=kit.reads:reads KITION_KIT_MOCK_VERSION=0.1.0 KITION_KIT_MOCK_PARTS=stack KITION_KIT_MOCK_READS='{}' exec '{}' \"$@\"\n",
            reads.display(),
            mock.display()
        ),
    )
    .unwrap_or_else(|err| panic!("{err}"));
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap_or_else(|err| panic!("{err}"));
    script
}

async fn call(kits: &KitManager, tool: &str, input: Value) -> Value {
    match tools::call_as(kits, tool, &input, tools::CallOptions::default(), "agent-me").await {
        Some(Ok(output)) => output.output,
        Some(Err(error)) => panic!("{tool}: {}", error.structured()),
        None => panic!("{tool} is not a kit tool"),
    }
}

#[tokio::test]
async fn a_call_reads_the_whole_document_once_before_and_once_after_a_write() {
    let Some(mock) = mock_binary() else {
        eprintln!("skipped: build kition-kit-mock first (cargo build -p kition-kit-mock)");
        return;
    };
    let bin = tempfile::tempdir().unwrap_or_else(|err| panic!("{err}"));
    let workspace = tempfile::tempdir().unwrap_or_else(|err| panic!("{err}"));
    let image = json!({ "name": "photo", "layers": [{ "id": 1, "name": "bg", "opacity": 100 }] });
    std::fs::write(workspace.path().join("a.reads"), image.to_string()).unwrap_or_else(|err| panic!("{err}"));
    let log = bin.path().join("reads.log");
    let kits = KitManager::new(Some(workspace.path().to_path_buf()), vec![(kit(), Some(launcher(bin.path(), &mock, &log)))]);
    let reads = || std::fs::read_to_string(&log).unwrap_or_default().lines().count();

    call(&kits, "reads_inspect", json!({ "path": "a.reads" })).await;
    assert_eq!(reads(), 1, "a read: the two checkpoints share one read");

    let before = reads();
    let step = json!({ "command": "layer.opacity", "params": { "layer": "#1", "opacity": 50 } });
    let ran = call(&kits, "reads_run", json!({ "path": "a.reads", "steps": [step] })).await;
    assert_eq!(ran["saved"], true, "{ran}");
    assert_eq!(reads() - before, 2, "a write: one read before it and one after");
    kits.shutdown().await;
}
