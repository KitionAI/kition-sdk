//! Replaying recorded edits: the ids a recording named, bound to the ids the replay allocates.
//!
//! A task's `setup` and `solution` are either `<prefix>_batch` operations (`{op, …}`) or
//! `<prefix>_run` steps (`{command, …}`) ([`are_steps`]). Its `bindings` map each recorded
//! creation id to what made it: a batch operation's `ref` (learned from the answer's `refs`), or a
//! run step's name `as` (learned from the answer's step entry with that `as`, whose `id` is the
//! object the name stands for). Later calls that name the recorded id name the replay's object.

use std::collections::BTreeMap;

use serde_json::Value;

pub(crate) type Bindings = BTreeMap<String, String>;

/// Whether `items` are `<prefix>_run` steps (`{command, …}`) rather than `<prefix>_batch`
/// operations (`{op, …}`).
pub(crate) fn are_steps(items: &[Value]) -> bool {
    items.first().is_some_and(|item| item.get("command").is_some())
}

/// The id a run answer's step named `name` stands for: the `id` of its entry in `completed`, as a
/// string (a number in its decimal form).
fn named_id(answer: &Value, name: &str) -> Option<String> {
    let entry = answer["completed"].as_array()?.iter().find(|entry| entry["as"].as_str() == Some(name))?;
    match &entry["id"] {
        Value::String(id) => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

#[derive(Default)]
pub(crate) struct ReplayIds(pub Bindings);

impl ReplayIds {
    /// Binds each recorded id whose `ref` (batch) or step name (run) `answer` answers.
    pub fn learn(&mut self, bindings: &Bindings, answer: &Value) {
        for (recorded, reference) in bindings {
            let actual = answer["refs"][reference].as_str().map(str::to_owned).or_else(|| named_id(answer, reference));
            if let Some(actual) = actual {
                self.0.insert(recorded.clone(), actual);
            }
        }
    }

    pub fn json(&self, value: &Value) -> Value {
        match value {
            Value::String(text) => Value::String(self.0.get(text).cloned().unwrap_or_else(|| text.clone())),
            Value::Array(items) => Value::Array(items.iter().map(|item| self.json(item)).collect()),
            Value::Object(members) => Value::Object(
                members.iter().map(|(key, value)| (self.0.get(key).cloned().unwrap_or_else(|| key.clone()), self.json(value))).collect(),
            ),
            other => other.clone(),
        }
    }

    pub fn arguments(&self, arguments: &Value) -> Value {
        let mut arguments = self.json(arguments);
        for op in arguments.get_mut("ops").and_then(Value::as_array_mut).into_iter().flatten() {
            for field in ["target", "in"] {
                if let Some(text) = op[field].as_str() {
                    let replaced = self
                        .0
                        .iter()
                        .filter_map(|(old, new)| text.strip_prefix(&format!("{old}.")).map(|path| (old.len(), format!("{new}.{path}"))))
                        .max_by_key(|(length, _)| *length);
                    if let Some((_, text)) = replaced {
                        op[field] = Value::String(text);
                    }
                }
            }
        }
        arguments
    }

    /// `items` (a task's `setup` or `solution`) with the recorded ids bound: batch operations as
    /// [`Self::arguments`] binds them, run steps as [`Self::step`] does.
    pub fn items(&self, items: &[Value]) -> Vec<Value> {
        if are_steps(items) {
            return items.iter().map(|step| self.step(step)).collect();
        }
        self.arguments(&serde_json::json!({ "ops": items }))["ops"].as_array().cloned().unwrap_or_default()
    }

    /// A run step with every recorded id it gives (a string anywhere in it) bound; its `command`
    /// and its name `as` are kept as written.
    pub fn step(&self, step: &Value) -> Value {
        let mut bound = self.json(step);
        if let (Some(members), Some(written)) = (bound.as_object_mut(), step.as_object()) {
            for key in ["command", "as"] {
                if let Some(value) = written.get(key) {
                    members.insert(key.to_owned(), value.clone());
                }
            }
        }
        bound
    }

    /// The arguments of a `<prefix>_run` call with the recorded ids bound: an id a step of an
    /// earlier call created is the replay's id; one that a step before it in this call creates
    /// (named `as` with the name its binding holds) is `"$<name>"`, which the kit resolves.
    pub fn run_arguments(&self, arguments: &Value, bindings: &Bindings) -> Value {
        let mut bound = self.json(arguments);
        let mut local = Self(self.0.clone());
        if let (Some(steps), Some(written)) = (bound["steps"].as_array_mut(), arguments["steps"].as_array()) {
            for (step, written) in steps.iter_mut().zip(written) {
                *step = local.step(written);
                if let Some(name) = written["as"].as_str() {
                    for (recorded, binding) in bindings {
                        if binding == name {
                            local.0.insert(recorded.clone(), format!("${name}"));
                        }
                    }
                }
            }
        }
        bound
    }

    pub fn batch_arguments(&self, arguments: &Value, bindings: &Bindings) -> Value {
        let original = arguments;
        let mut arguments = self.arguments(original);
        let mut local = Self(self.0.clone());
        for (op, original) in
            arguments.get_mut("ops").and_then(Value::as_array_mut).into_iter().flatten().zip(original["ops"].as_array().into_iter().flatten())
        {
            *op = local.arguments(&serde_json::json!({"ops":[original]}))["ops"][0].clone();
            if op["op"] == "create"
                && let Some(reference) = op["ref"].as_str()
            {
                for (recorded, binding) in bindings {
                    if binding == reference {
                        local.0.insert(recorded.clone(), reference.to_owned());
                    }
                }
            }
        }
        if let Some(load) = arguments.get_mut("load") {
            *load = local.json(&original["load"]);
        }
        arguments
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn bindings() -> Bindings {
        Bindings::from([("recorded-card".to_owned(), "card".to_owned())])
    }

    #[test]
    fn a_run_answer_binds_the_id_its_named_step_stands_for() {
        let mut ids = ReplayIds::default();
        ids.learn(&bindings(), &json!({ "completed": [{ "command": "shape.add" }, { "command": "shape.add", "as": "card", "id": "shape:9" }] }));
        assert_eq!(ids.0.get("recorded-card").map(String::as_str), Some("shape:9"));
        let mut numbered = ReplayIds::default();
        numbered.learn(&bindings(), &json!({ "completed": [{ "command": "shape.add", "as": "card", "id": 7, "result": { "id": 7 } }] }));
        assert_eq!(numbered.0.get("recorded-card").map(String::as_str), Some("7"), "a number is bound in its decimal form");
        let mut unnamed = ReplayIds::default();
        unnamed.learn(&bindings(), &json!({ "completed": [{ "command": "shape.add", "as": "other", "id": "shape:3" }] }));
        assert!(unnamed.0.is_empty(), "only the step with the binding's name");
    }

    #[test]
    fn a_later_run_names_the_replays_object_and_a_later_step_of_the_same_run_its_name() {
        let replayed = ReplayIds(Bindings::from([("recorded-card".to_owned(), "shape:9".to_owned())]));
        let later = replayed.run_arguments(
            &json!({ "path": "a.deck", "steps": [{ "command": "shape.color", "params": { "id": "recorded-card", "color": "red" }, "on": ["recorded-card"] }] }),
            &bindings(),
        );
        assert_eq!(later["steps"][0]["params"]["id"], "shape:9");
        assert_eq!(later["steps"][0]["on"][0], "shape:9");
        assert_eq!(later["steps"][0]["params"]["color"], "red");
        let fresh = ReplayIds::default();
        let same = fresh.run_arguments(
            &json!({ "steps": [
                { "command": "shape.text", "params": { "id": "recorded-card", "text": "before" } },
                { "command": "shape.add", "as": "card" },
                { "command": "shape.text", "params": { "id": "recorded-card", "text": "after" } }
            ] }),
            &bindings(),
        );
        assert_eq!(same["steps"][0]["params"]["id"], "recorded-card", "no step before it created the object");
        assert_eq!(same["steps"][1], json!({ "command": "shape.add", "as": "card" }));
        assert_eq!(same["steps"][2]["params"]["id"], "$card");
    }

    #[test]
    fn a_steps_command_and_name_are_kept_as_written() {
        let ids = ReplayIds(Bindings::from([("card".to_owned(), "shape:1".to_owned()), ("shape.add".to_owned(), "other".to_owned())]));
        let step = ids.step(&json!({ "command": "shape.add", "as": "card", "params": { "id": "card" } }));
        assert_eq!(step, json!({ "command": "shape.add", "as": "card", "params": { "id": "shape:1" } }));
        assert!(are_steps(&[step]));
        assert!(!are_steps(&[json!({ "op": "command", "id": "shape.add" })]));
        assert!(!are_steps(&[]));
    }
}
