//! A new document from a template, settled into the workspace it was made in (`KitTemplates 1.0`
//! TA2, TA4, TA7; kit-assets standard 9.4): the host side of `template.instantiate` for a host that
//! has the workspace's attachment store, `.kition/objects/` ([`ObjectStore`]). The Kits Service's
//! `template.new` and `kition template new` in a workspace run it on what the kit answered.
//!
//! The Kit Process Protocol gives a kit no asset store, so a kit writes the new document as a
//! package when it carries objects (section 7); the store is the host's, and the host settles:
//!
//! - every object of a package the kit wrote is put into the store unless the store holds it (TA2:
//!   bytes that do not hash to their name are never written);
//! - `assets.copied` keeps only the objects put now: one the store held already is neither copied
//!   nor missing;
//! - `assets.missing` drops every hash the store holds (TA4: an object is looked for in the new
//!   document's storage before it is missing);
//! - the target becomes the plain document. A kept comments part (TI5) has no place in the
//!   workspace until the document has a state of its own (document data D-rules), so the target is
//!   then a package of the document and its comments part only, its objects in the store.
//!
//! A kit that wrote the plain file has its `assets.missing` checked against the store the same
//! way. A host without a store keeps what the kit wrote.

use std::collections::BTreeSet;
use std::fs;
use std::io::Write as _;
use std::path::Path;

use kition_document_store::ObjectStore;
use kition_kdm::asset::asset_hash_of;
use kition_kit_process_protocol::TemplateInstantiateResult;
use kition_package::{PackRequest, pack};

/// Settles the new document the kit wrote to `target` (an absolute path in `workspace`) into the
/// attachment store of `workspace`, and answers `result` as the host reports it. An error leaves
/// the target as the kit wrote it.
pub fn settle(workspace: &Path, target: &Path, mut result: TemplateInstantiateResult) -> Result<TemplateInstantiateResult, String> {
    let store = ObjectStore::new(workspace);
    let failed = |error: std::io::Error| format!("the attachment store of the workspace: {error}");
    let held = |reference: &str| asset_hash_of(reference).is_some_and(|hash| store.holds(hash).unwrap_or(false));
    let bytes = fs::read(target).map_err(|error| format!("the new document {} does not read: {error}", target.display()))?;
    let package = kition_package::unpack(&bytes).map_err(|why| format!("the kit wrote a package that does not read: {why}"))?;
    let Some(package) = package else {
        result.assets.missing.retain(|asset| !held(&asset.asset));
        return Ok(result);
    };
    let mut written = BTreeSet::new();
    for (hash, object) in &package.objects {
        if store.put(hash, &object.bytes, &object.mime).map_err(failed)? {
            written.insert(hash.as_str());
        }
    }
    result.assets.copied.retain(|asset| asset_hash_of(&asset.asset).is_some_and(|hash| written.contains(hash)));
    result.assets.missing.retain(|asset| !held(&asset.asset));
    let plain = match &package.comments {
        Some(comments) => pack(&PackRequest {
            kit: &package.kit,
            file_name: &package.file_name,
            document: &package.document,
            comments: Some(comments),
            objects: Vec::new(),
        })?,
        None => package.document,
    };
    replace(target, &plain).map_err(|error| format!("the new document {} does not write: {error}", target.display()))?;
    let metadata = fs::metadata(target).map_err(|error| format!("the new document {} does not read: {error}", target.display()))?;
    result.version = kition_kit_host::files::version_of(&metadata);
    Ok(result)
}

/// Replaces the file `path` with `bytes` in one rename, so a reader sees the old bytes or the new.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let folder = path.parent().ok_or_else(|| std::io::Error::other("no folder"))?;
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let temporary = folder.join(format!(".{name}.kition-{}.part", hex::encode(rand::random::<[u8; 8]>())));
    let written = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use kition_kdm::asset::{AssetRef, sha256_hex};
    use kition_kit_process_protocol::TemplateAssets;
    use kition_package::{DEFAULT_MIME, Object, unpack};

    fn result(copied: &[&str], missing: &[&str]) -> TemplateInstantiateResult {
        let refs = |hashes: &[&str]| hashes.iter().map(|hash| AssetRef::new(hash, DEFAULT_MIME)).collect();
        TemplateInstantiateResult {
            name: "new.md".into(),
            version: "\"kit\"".into(),
            format: "md".into(),
            lossy: Vec::new(),
            assets: TemplateAssets { copied: refs(copied), missing: refs(missing) },
            properties: None,
        }
    }

    #[test]
    fn a_package_the_kit_wrote_settles_into_the_store_and_the_plain_document() {
        let temp = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let root = fs::canonicalize(temp.path()).unwrap_or_else(|error| panic!("{error}"));
        let store = ObjectStore::new(&root);
        let (logo, photo, absent, elsewhere) = (sha256_hex(b"logo"), sha256_hex(b"photo"), "e".repeat(64), sha256_hex(b"elsewhere"));
        // The store holds the photo and another object already.
        assert!(store.put(&photo, b"photo", "image/png").unwrap_or(false) && store.put(&elsewhere, b"elsewhere", "image/png").unwrap_or(false));
        let document = format!("kition-asset:{logo} kition-asset:{photo} kition-asset:{absent} kition-asset:{elsewhere}");
        let object = |bytes: &[u8]| Object { bytes: bytes.to_vec(), mime: "image/png".into() };
        let (logo_object, photo_object) = (object(b"logo"), object(b"photo"));
        let package = pack(&PackRequest {
            kit: "kit.note",
            file_name: "new.md",
            document: document.as_bytes(),
            comments: None,
            objects: vec![(&logo, &logo_object), (&photo, &photo_object)],
        })
        .unwrap_or_default();
        let target = root.join("new.md");
        fs::write(&target, &package).unwrap_or_else(|error| panic!("{error}"));
        let settled = settle(&root, &target, result(&[&logo, &photo], &[&absent, &elsewhere])).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(fs::read(&target).ok(), Some(document.into_bytes()), "the plain document");
        assert!(store.holds(&logo).unwrap_or(false), "the object the store lacked is put");
        let hashes = |refs: &[AssetRef]| refs.iter().filter_map(|asset| asset_hash_of(&asset.asset).map(str::to_owned)).collect::<Vec<_>>();
        assert_eq!(hashes(&settled.assets.copied), vec![logo.clone()], "the object the store held is not copied");
        assert_eq!(hashes(&settled.assets.missing), vec![absent.clone()], "the object the store holds is not missing");
        assert_ne!(settled.version, "\"kit\"", "the version of the file as it is now");

        // A plain file: only its missing list is checked against the store.
        let plain = root.join("plain.md");
        fs::write(&plain, format!("kition-asset:{elsewhere} kition-asset:{absent}")).unwrap_or_else(|error| panic!("{error}"));
        let settled = settle(&root, &plain, result(&[], &[&elsewhere, &absent])).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(hashes(&settled.assets.missing), vec![absent.clone()]);
        assert_eq!(settled.version, "\"kit\"", "the file is left as the kit wrote it");

        // A kept comments part stays in a package beside the document; the objects go to the store.
        let part = serde_json::to_vec(&serde_json::json!({
            "format": "kition-comments/1", "role": "home", "file": { "sha256": sha256_hex(b"words kition-asset:") }, "threads": []
        }))
        .unwrap_or_default();
        let fresh = sha256_hex(b"fresh");
        let fresh_object = object(b"fresh");
        let words = format!("words kition-asset:{fresh}");
        let package = pack(&PackRequest {
            kit: "kit.note",
            file_name: "kept.md",
            document: words.as_bytes(),
            comments: Some(&part),
            objects: vec![(&fresh, &fresh_object)],
        })
        .unwrap_or_default();
        let kept = root.join("kept.md");
        fs::write(&kept, &package).unwrap_or_else(|error| panic!("{error}"));
        let settled = settle(&root, &kept, result(&[&fresh], &[])).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(hashes(&settled.assets.copied), vec![fresh.clone()]);
        let read = unpack(&fs::read(&kept).unwrap_or_default()).ok().flatten().unwrap_or_else(|| panic!("a package of the comments part"));
        assert!(read.objects.is_empty() && read.comments.as_deref() == Some(part.as_slice()) && read.document == words.as_bytes());
        assert!(store.holds(&fresh).unwrap_or(false));
        let leftovers =
            fs::read_dir(&root).map(|entries| entries.flatten().filter(|entry| entry.file_name().to_string_lossy().ends_with(".part")).count());
        assert_eq!(leftovers.ok(), Some(0));
    }
}
