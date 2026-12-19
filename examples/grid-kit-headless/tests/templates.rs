//! The template conformance check (`kition_headless::template_ready`) on the reference grid kit,
//! as a kit adopts it: one test file naming its sample templates and its backend. A grid file holds
//! no KDM state (`FileIdentity::NotEmbedded`) and the engine keeps the default format function, so a
//! new grid is the template's bytes; the check confirms it carries no Kition id, opens, and that
//! the refusals of `template.instantiate` hold. The grid kit's own manifest does not list the
//! feature, so the test lists it.

use kition_headless::template_ready::{self, Template};
use kition_headless::{FileIdentity, Headless, KitInfo};
use serde_json::{Value, json};

fn manifest() -> String {
    let mut manifest: Value = serde_json::from_str(include_str!("../../grid-kit/kit.json")).unwrap();
    manifest["headless"]["features"] = json!(["file.identity", "template.instantiate"]);
    manifest.to_string()
}

#[test]
fn the_grid_kit_instantiates_templates_by_the_rules() {
    let manifest = manifest();
    let templates = [Template::new("fixture.grid", include_bytes!("../../grid-kit/fixture.grid").as_slice())];
    let kit = || {
        let info = KitInfo::from_manifest(&manifest, &[], &[]).unwrap();
        Headless::<grid_kit::GridDocument>::new(info).with_file_identity(FileIdentity::NotEmbedded)
    };
    template_ready::check(&manifest, &templates, &(), kit).unwrap();
}
