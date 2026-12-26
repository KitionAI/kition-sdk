//! What a kit answers for the values its object model declares (`derived`, Kit Process Protocol
//! `model.derived`): each, but the `onDemand` ones, for every object of the type, `null` where the object
//! has none. A host takes an answer that leaves one out as a failed read and keeps no read of the document
//! with it, so every call reads the whole document again, and a premise on a value is unknown after anybody
//! else's change. Nothing else in a kit's tests shows it: each value that is there is right.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use kition_kit_server::protocol::Origin;
use kition_kit_server::{KitBackend, RpcError};
use serde_json::{Map, Value, json};

use super::{Package, Workspace, detail, open};

/// The objects a message names, of all that lack a value.
const NAMED: usize = 3;

/// The declared values are answered for every object of `basic`, and of the document `edit.json` makes of it.
pub(super) fn derived<B: KitBackend>(package: &Package, kit: &mut B, workspace: &Workspace) -> Result<(), Vec<String>> {
    if !kit.serves_model() {
        return Ok(());
    }
    let id = open(kit, workspace, package.basic()?)?;
    let failed = |method: &str, e: &RpcError| vec![format!("{method} failed: {}", detail(e))];
    let described = kit.model("model.describe", json!({ "documentId": id })).map_err(|e| failed("model.describe", &e))?;
    let declared = declared(&described);
    if declared.is_empty() {
        return Ok(());
    }
    let names: BTreeSet<&str> = declared.values().flatten().copied().collect();
    for edited in [false, true] {
        if edited {
            for (command, params) in &package.edit {
                // A step that is refused is told by `act`.
                let _ = kit.execute(&id, command, params.clone(), Origin::Agent);
            }
        }
        let held = kit.model("model.batch", json!({ "documentId": id, "ops": [], "objects": true })).map_err(|e| failed("model.batch", &e))?;
        let answer = kit.model("model.derived", json!({ "documentId": id, "names": names })).map_err(|e| failed("model.derived", &e))?;
        let lacking = lacking(&declared, &held, &answer);
        if !lacking.is_empty() {
            return Err(lacking);
        }
    }
    Ok(())
}

/// The values each type declares and a read asks for, by type.
fn declared(described: &Value) -> BTreeMap<&str, Vec<&str>> {
    let types = described["types"].as_object().into_iter().flatten();
    types
        .filter_map(|(ty, def)| {
            let facts = def["derived"].as_object()?.iter().filter(|(_, fact)| fact["onDemand"] != true);
            let names: Vec<&str> = facts.map(|(name, _)| name.as_str()).collect();
            (!names.is_empty()).then_some((ty.as_str(), names))
        })
        .collect()
}

/// One line for each value that `answer` (`model.derived`) leaves out for an object of `held`.
fn lacking(declared: &BTreeMap<&str, Vec<&str>>, held: &Value, answer: &Value) -> Vec<String> {
    let none = Map::new();
    let answered: HashMap<String, &Map<String, Value>> =
        list(answer).iter().map(|object| (id_text(&object["id"]), object["values"].as_object().unwrap_or(&none))).collect();
    let mut lines = Vec::new();
    for (ty, names) in declared {
        let ids: Vec<String> = list(held).iter().filter(|object| object["type"] == *ty).map(|object| id_text(&object["id"])).collect();
        for name in names {
            let without: Vec<&str> =
                ids.iter().filter(|id| !answered.get(*id).is_some_and(|values| values.contains_key(*name))).map(String::as_str).collect();
            if without.is_empty() {
                continue;
            }
            let more = if without.len() > NAMED { ", ..." } else { "" };
            let shown: Vec<&str> = without.iter().copied().take(NAMED).collect();
            lines.push(format!(
                "model.derived leaves `{name}` out for {} of {} `{ty}` objects ({}{more}): a declared value is answered for every object of its \
                 type, null where it has none, or declared `onDemand`",
                without.len(),
                ids.len(),
                shown.join(", "),
            ));
        }
    }
    lines
}

fn list(answer: &Value) -> &[Value] {
    answer["objects"].as_array().map_or(&[][..], Vec::as_slice)
}

fn id_text(id: &Value) -> String {
    id.as_str().map_or_else(|| id.to_string(), str::to_owned)
}
