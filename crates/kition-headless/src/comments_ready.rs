//! The contract of the seven comment commands ([`kition_kit::testing::check_comments`]) on a kit's
//! headless backend, run as Kition's agent runs them: through the gate, an agent's times in seconds,
//! on a file of `conformance/`, with the comments kept beside the file as a host keeps them. A kit
//! runs it from its own tests beside [`crate::agent_ready::check`]:
//!
//! ```ignore
//! #[test]
//! fn an_agents_comments_are_as_in_every_kit() {
//!     let repo = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
//!     let comments = Comments {
//!         file: "basic.sketch",
//!         places: |_| {
//!             Ok(CommentPlaces {
//!                 anchor: CommentPlace::new(json!({ "ids": ["shape:1"] })),
//!                 elsewhere: CommentPlace::new(json!({ "ids": ["shape:2"] })),
//!                 orphan: Orphan::After(vec![("shape.delete".into(), json!({ "ids": ["shape:1"] }))]),
//!             })
//!         },
//!         select: Selection::Ids,
//!         role: |doc, role| doc.session_mut().set_comment_role(role),
//!         undoes: true,
//!     };
//!     kition_headless::comments_ready::check(include_str!("../../../kit.json"), repo, headless, comments).unwrap();
//! }
//! ```

use std::collections::HashMap;
use std::path::Path;

use kition_kit::KitDocument;
use kition_kit::comments::{COMMANDS, Role};
use kition_kit::kdm::asset::sha256_hex;
use kition_kit::kdm::comments_part::{CommentsRole, KitionComments};
use kition_kit::testing::{CommentCaller, CommentKit, CommentRefusal, Selected, check_comments};
pub use kition_kit::testing::{CommentPlace, CommentPlaces, Orphan};
use kition_kit_server::protocol::{Origin, seconds};
use kition_kit_server::{KitBackend, RpcError};
use serde_json::{Map, Value, json};

use crate::Headless;
use crate::agent_ready::{Workspace, open};

/// Runs a command as an agent and answers what it answered, or the refusal's words.
pub type RunAsAgent<'a> = dyn FnMut(&str, Value) -> Result<Value, String> + 'a;

/// What the contract needs to know of a kit.
pub struct Comments<D> {
    /// The file of `conformance/` it writes comments in, `basic.<ext>`. A kit whose formats keep
    /// comments differently (in the file, beside it) runs the contract for a file of each.
    pub file: &'static str,
    /// Where the threads go in that file. A kit whose file has nothing to comment on makes it first, with
    /// the commands it is given a way to run.
    pub places: fn(&mut RunAsAgent<'_>) -> Result<CommentPlaces, String>,
    /// How a person selects what an anchor is on.
    pub select: Selection<D>,
    /// Gives the document the role its host gives the person, as the editor's `setCommentRole` does.
    pub role: fn(&mut D, Role),
    /// Whether a comment write is a step an undo takes back ([`CommentKit::undoes`]).
    pub undoes: bool,
}

/// How a person selects what an anchor is on, so that an agent's comment can be seen to leave it
/// alone.
pub enum Selection<D> {
    /// The objects of the anchor's `ids`, as a step's `on` selects them
    /// ([`KitDocument::set_context`]).
    Ids,
    /// The kit's own way, with the anchor as its editor sends it: the characters, the cells, the time.
    By(fn(&mut D, &Value) -> Result<(), String>),
    /// The kit has no selection a comment could go to: why.
    Never(&'static str),
}

/// Checks that an agent is offered the seven comment commands, each saying what it answers, that
/// selecting two places tells them apart, and runs [`check_comments`] on them. `repo` holds
/// `conformance/`, `kit` makes a fresh backend. Returns every failure.
pub fn check<D: KitDocument + Send + 'static>(
    manifest: &str,
    repo: &Path,
    kit: impl Fn() -> Headless<D>,
    comments: Comments<D>,
) -> Result<(), Vec<String>> {
    let manifest: Value = serde_json::from_str(manifest).map_err(|error| vec![format!("kit.json is not JSON: {error}")])?;
    let extension = comments.file.rsplit_once('.').map_or_else(String::new, |(_, extension)| format!(".{}", extension.to_lowercase()));
    let home = manifest.pointer("/collaboration/comments/home").and_then(Value::as_array);
    let home = home.is_some_and(|home| home.iter().filter_map(Value::as_str).any(|kept| kept.to_lowercase() == extension));
    let part = if home { CommentsRole::Home } else { CommentsRole::Mirror };
    let fresh = || {
        let mut kit = kit();
        let workspace = Workspace::new(repo, "comments").map_err(|errors| errors.join("; "))?;
        kit.set_host(workspace.folder.host());
        let id = open(&mut kit, &workspace, comments.file).map_err(|errors| errors.join("; "))?;
        Ok(Opened { kit, workspace, comments: &comments, id, part, times: None })
    };

    let mut failures = fresh().and_then(|mut opened| opened.offered()).unwrap_or_else(|error| vec![error]);
    failures.extend(fresh().and_then(|mut opened| opened.selects()).err().map(|error| format!("selection: {error}")));
    failures.extend(check_comments(fresh).err().unwrap_or_default());
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// A copy of the file, open in a backend of its own.
struct Opened<'a, D> {
    kit: Headless<D>,
    workspace: Workspace,
    comments: &'a Comments<D>,
    id: String,
    /// Whether the file keeps its comments, or the part beside it does (`collaboration.comments.home`).
    part: CommentsRole,
    /// The commands whose parameters or answer hold a time, once read.
    times: Option<HashMap<String, (Value, Option<Value>)>>,
}

impl<D: KitDocument + Send + 'static> Opened<'_, D> {
    /// What is wrong with the seven commands as an agent is offered them.
    fn offered(&mut self) -> Result<Vec<String>, String> {
        let listed = self.kit.agent_commands(Some(&self.id)).map_err(|error| said(&error))?;
        let missing = |id: &&str| match listed.iter().find(|command| command.id == **id) {
            None => Some(format!("offered: an agent is not offered {id} (kit.json `agent.editorOnly` keeps it for a person, or the kit has none)")),
            Some(command) if command.output.is_none() => Some(format!("offered: {id} does not say what it answers")),
            Some(_) => None,
        };
        Ok(COMMANDS.iter().filter_map(missing).collect())
    }

    /// That selecting one place and then the other is seen in what the editor shows, where the kit
    /// says what that is ([`KitDocument::editor_state`]): a selection that selects nothing would let a
    /// kit pass that puts an agent's comment on it.
    fn selects(&mut self) -> Result<(), String> {
        let places = CommentKit::places(self)?;
        let mut shown = Vec::new();
        for place in [&places.elsewhere, &places.anchor] {
            if let Selected::Never(_) = self.select(place)? {
                return Ok(());
            }
            shown.push(self.document()?.editor_state());
        }
        match shown.as_slice() {
            [one, other] if one == other && !one.is_null() => Err(format!("selecting one place and then another leaves the editor as it was: {one}")),
            _ => Ok(()),
        }
    }

    fn document(&mut self) -> Result<&mut D, String> {
        let index = self.kit.position(&self.id).map_err(|error| said(&error))?;
        self.kit.docs.get_mut(index).map(|open| &mut open.doc).ok_or_else(|| "the document is closed".to_owned())
    }

    fn run_as(&mut self, origin: Origin, command: &str, params: Value) -> Result<Value, CommentRefusal> {
        let Value::Object(params) = params else {
            return Err(CommentRefusal::new(format!("{command}: the parameters are an object, not {params}"), "invalid-params"));
        };
        self.kit.execute(&self.id, command, params, origin).map(|ran| ran.result.unwrap_or(Value::Null)).map_err(|error| refusal(&error))
    }

    /// Runs a command as Kition's tools run an agent's: the times of its parameters and of its answer
    /// are seconds, and the engine's are ticks, where the catalogue marks them.
    fn run_as_agent(&mut self, command: &str, mut params: Value) -> Result<Value, CommentRefusal> {
        let times = match self.times.take() {
            Some(times) => times,
            None => {
                let listed = self.kit.agent_commands(Some(&self.id)).map_err(|error| refusal(&error))?;
                let timed = |schema: &Value| seconds::holds_time(schema);
                listed
                    .into_iter()
                    .filter(|command| timed(&command.params) || command.output.as_ref().is_some_and(timed))
                    .map(|command| (command.id, (command.params, command.output)))
                    .collect()
            }
        };
        let schemas = self.times.insert(times).get(command).cloned();
        if let Some((schema, _)) = &schemas {
            seconds::ticks_in(schema, &mut params, "/params", "params").map_err(|why| CommentRefusal::new(why, "invalid-params"))?;
        }
        let mut answer = self.run_as(Origin::Agent, command, params)?;
        if let Some((_, Some(schema))) = &schemas {
            seconds::seconds_out(schema, &mut answer);
        }
        Ok(answer)
    }

    /// The comments part a host keeps of the document just saved: what the kit lists to the editor.
    fn part(&mut self) -> Result<Value, String> {
        let list = self.run_as(Origin::User, "comment.list", json!({})).map_err(|refusal| refusal.words)?;
        let list = if list.is_array() { json!({ "threads": list }) } else { list };
        let bytes = std::fs::read(self.workspace.root.join(self.comments.file)).map_err(|error| error.to_string())?;
        let part = KitionComments::from_list(self.part, &sha256_hex(&bytes), &list)
            .map_err(|why| format!("what the kit lists to its host is no comments part: {why}"))?;
        serde_json::from_slice(&part.to_json()).map_err(|error| error.to_string())
    }
}

impl<D: KitDocument + Send + 'static> CommentKit for Opened<'_, D> {
    fn places(&mut self) -> Result<CommentPlaces, String> {
        let places = self.comments.places;
        places(&mut |command, params| self.run_as_agent(command, params).map_err(|refusal| refusal.words))
    }

    fn run(&mut self, caller: CommentCaller, command: &str, params: Value) -> Result<Value, CommentRefusal> {
        match caller {
            CommentCaller::Agent => self.run_as_agent(command, params),
            CommentCaller::Person => self.run_as(Origin::User, command, params),
        }
    }

    fn state(&mut self) -> Result<Value, String> {
        let info = self.kit.document(&self.id).map_err(|error| said(&error))?;
        let doc = self.document()?;
        Ok(
            json!({ "revision": doc.revision(), "dirty": info.dirty, "canUndo": info.can_undo, "canRedo": info.can_redo, "undoStep": doc.undo_step() }),
        )
    }

    fn set_role(&mut self, role: Role) -> Result<(), String> {
        let set = self.comments.role;
        set(self.document()?, role);
        Ok(())
    }

    fn select(&mut self, place: &CommentPlace) -> Result<Selected, String> {
        match self.comments.select {
            Selection::Never(why) => return Ok(Selected::Never(why)),
            Selection::By(select) => select(self.document()?, &place.for_editor())?,
            Selection::Ids => {
                let Some(ids) = place.anchor.get("ids").filter(|ids| ids.as_array().is_some_and(|ids| !ids.is_empty())) else {
                    return Err(format!("the anchor {} names no `ids`: say how a person selects what it is on (`Selection::By`)", place.anchor));
                };
                self.kit.context_set(&self.id, &Map::from_iter([("on".to_owned(), ids.clone())])).map_err(|error| said(&error))?;
            }
        }
        Ok(Selected::Yes)
    }

    /// Saves, closes and opens the file as a host does: what the kit lists to it is kept beside the
    /// file, and given back to a kit that takes it (`model.reconcileComments`).
    fn reopen(&mut self) -> Result<(), String> {
        self.kit.save(&self.id, None, None).map_err(|error| said(&error))?;
        let part = self.part()?;
        self.kit.close(&self.id, false).map_err(|error| said(&error))?;
        self.id = open(&mut self.kit, &self.workspace, self.comments.file).map_err(|errors| errors.join("; "))?;
        self.times = None;
        match self.kit.model("model.reconcileComments", json!({ "documentId": self.id, "part": part })) {
            Err(error) if error.code != RpcError::METHOD_NOT_FOUND => {
                Err(format!("the comments kept beside the file could not be brought in: {}", said(&error)))
            }
            _ => Ok(()),
        }
    }

    fn undoes(&self) -> bool {
        self.comments.undoes
    }
}

/// An error as a refused command: its code is the one the engine's words begin with, else the reason
/// it was answered with (`invalid_params`).
fn refusal(error: &RpcError) -> CommentRefusal {
    let data = |key: &str| error.data.as_ref().and_then(|data| data.get(key)).and_then(Value::as_str);
    let reason = data("reason").unwrap_or("failed").replace('_', "-");
    let engine = CommentRefusal::new(data("detail").unwrap_or(&error.message), &reason);
    CommentRefusal { words: said(error), ..engine }
}

/// Every word of an error its caller reads: the message, and the detail or the list of what is wrong.
fn said(error: &RpcError) -> String {
    match &error.data {
        Some(data) => format!("{} {data}", error.message),
        None => error.message.clone(),
    }
}

#[cfg(test)]
mod tests;
