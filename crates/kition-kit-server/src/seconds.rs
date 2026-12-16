//! Times in seconds on a connection that asked for them (protocol section 4, feature
//! [`TIME_SECONDS_FEATURE`](crate::protocol::TIME_SECONDS_FEATURE)): the kit declares and stores ticks (`unit: tick`, `kdm.Tick`), the
//! client reads and writes one JSON number of seconds. The conversion is the one Kition's MCP server
//! applies ([`crate::protocol::seconds`]), from what the kit itself declares: its command schemas
//! (`command.list`) and its object model (`model.describe`).
//!
//! On such a connection:
//! - `command.list` shows every time of a command's `params` and `output` as seconds;
//! - `command.execute` reads the times of `params` as seconds, before the kit (and its gate) sees
//!   them, and answers the times of `result` in seconds;
//! - a `model.*` request reads its `ops` (a `create`'s fields, a `set`'s value, a `command` op's
//!   params) as seconds, and its answer (objects read, change sets) gives them in seconds;
//! - diagnostics (`file.check`, and any in an answer above) give `target.time` in seconds;
//! - a refusal's `data` gives the times of its objects and conflict places in seconds.
//!
//! What the kit's manifest (`kit.json`) declares stays in ticks, because the kit process does not
//! read it: `view.describe`'s `state` (`agent.details`), `view.screenshot`'s `target`
//! (`agent.render`), the `context.*` requests, and notifications, which go to every connection
//! alike. `model.describe` answers the kit's declarations as they are (`unit: tick`).

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{Map, Value};

use crate::protocol::seconds as time;

/// A command's params and output schemas, for the commands whose schemas hold a time.
pub(crate) type Commands = HashMap<String, (Value, Option<Value>)>;
/// The object model's fields that hold times, by type ([`time::timed_fields`]).
pub(crate) type Fields = HashMap<String, Map<String, Value>>;

/// What a connection with times in seconds has read of the kit's declarations.
#[derive(Default)]
pub(crate) struct Times {
    /// The commands holding times, by the document they were listed for.
    pub commands: HashMap<Option<String>, Arc<Commands>>,
    /// The object model's timed fields, once read (empty for a kit without an object model).
    pub fields: Option<Arc<Fields>>,
}

/// The commands of a `command.list` answer whose schemas hold a time.
pub(crate) fn timed(commands: &[crate::CommandSummary]) -> Commands {
    commands
        .iter()
        .filter(|command| time::holds_time(&command.params) || command.output.as_ref().is_some_and(time::holds_time))
        .map(|command| (command.id.clone(), (command.params.clone(), command.output.clone())))
        .collect()
}

/// A `command.list` answer as this connection reads it: every time a number of seconds.
pub(crate) fn list_out(answer: &mut Value) {
    for command in answer.get_mut("commands").and_then(Value::as_array_mut).into_iter().flatten() {
        for side in ["params", "output"] {
            if let Some(schema) = command.get_mut(side) {
                time::as_seconds(schema);
            }
        }
    }
}

/// The seconds of `command.execute`'s `params` as ticks, by the command's schema.
pub(crate) fn execute_in(commands: &Commands, command: &str, params: &mut Value) -> Result<(), String> {
    match commands.get(command) {
        Some((schema, _)) => time::ticks_in(schema, params, "/params", "params"),
        None => Ok(()),
    }
}

/// The seconds of a `model.*` request's `ops` as ticks: a `command` op's params by its command's
/// schema, a `create`'s fields and a `set`'s value by the object model.
pub(crate) fn model_in(commands: &Commands, fields: &Fields, params: &mut Value) -> Result<(), String> {
    let Some(ops) = params.get_mut("ops") else { return Ok(()) };
    for (index, op) in ops.as_array_mut().into_iter().flatten().enumerate() {
        if op["op"] != "command" {
            continue;
        }
        let Some((schema, _)) = op["id"].as_str().and_then(|id| commands.get(id)) else { continue };
        if let Some(params) = op.get_mut("params") {
            time::ticks_in(schema, params, &format!("/ops/{index}/params"), "params").map_err(|why| format!("op {index}: {why}"))?;
        }
    }
    time::ops_in(fields, ops, "/ops")
}

/// The ticks of an answer (or a refusal's data) as seconds: the objects it reads or changes, its
/// conflicts' places, and its diagnostics, for a kit that keeps times in ticks.
pub(crate) fn answer_out(commands: &Commands, fields: &Fields, answer: &mut Value) {
    if !fields.is_empty() {
        time::objects_out(fields, answer);
        time::places_out(answer);
    }
    if !fields.is_empty() || !commands.is_empty() {
        time::diagnostics_out(answer, commands);
    }
}

/// `command.execute`'s answer: its `result` by the command's output schema, then as any answer.
pub(crate) fn execute_out(commands: &Commands, fields: &Fields, command: &str, answer: &mut Value) {
    if let (Some((_, Some(output))), Some(result)) = (commands.get(command), answer.get_mut("result")) {
        time::seconds_out(output, result);
    }
    answer_out(commands, fields, answer);
}

/// The numbers of a request's text that the boundary reads exactly, by their pointer in its
/// `params`.
pub(crate) fn literals(text: &str) -> HashMap<String, String> {
    time::literals(text, "/params")
}

#[cfg(test)]
#[path = "seconds_tests.rs"]
mod tests;
