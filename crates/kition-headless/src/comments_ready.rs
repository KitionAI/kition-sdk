//! The contract of the seven comment commands ([`kition_kit::testing::check_comments`]) on a kit's
//! headless backend, run as Kition's agent runs them: through the gate, on a file of
//! `conformance/`, with the comments kept beside the file as a host keeps them. A kit runs it from
//! its own tests beside [`crate::agent_ready::check`]:
//!
//! ```ignore
//! #[test]
//! fn an_agents_comments_are_as_in_every_kit() {
//!     let repo = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
//!     let comments = Comments {
//!         file: "basic.sketch",
//!         places: |_| {
//!             Ok(CommentPlaces {
//!                 anchor: json!({ "ids": ["shape:1"] }),
//!                 elsewhere: json!({ "ids": ["shape:2"] }),
//!                 editor: None,
//!                 orphan: Orphan::After(vec![("shape.delete".into(), json!({ "ids": ["shape:1"] }))]),
//!             })
//!         },
//!         role: |doc, role| doc.session_mut().set_comment_role(role),
//!         undoes: true,
//!     };
//!     kition_headless::comments_ready::check(include_str!("../../../kit.json"), repo, headless, comments).unwrap();
//! }
//! ```

use std::path::Path;

use kition_kit::KitDocument;
use kition_kit::comments::{COMMANDS, Role};
use kition_kit::kdm::asset::sha256_hex;
use kition_kit::kdm::comments_part::{CommentsRole, KitionComments};
use kition_kit::testing::{CommentCaller, CommentKit, check_comments};
pub use kition_kit::testing::{CommentPlaces, Orphan};
use kition_kit_server::protocol::Origin;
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
    /// Gives the document the role its host gives the person, as the editor's `setCommentRole` does.
    pub role: fn(&mut D, Role),
    /// Whether a comment write is a step an undo takes back ([`CommentKit::undoes`]).
    pub undoes: bool,
}

/// Checks that an agent is offered the seven comment commands, each saying what it answers, and runs
/// [`check_comments`] on them. `repo` holds `conformance/`, `kit` makes a fresh backend. Returns every
/// failure.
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
        Ok(Opened { kit, workspace, comments: &comments, id, part })
    };

    let mut failures = fresh().and_then(|mut opened| opened.offered()).unwrap_or_else(|error| vec![error]);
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

    fn run_as(&mut self, origin: Origin, command: &str, params: Value) -> Result<Value, String> {
        let Value::Object(params) = params else { return Err(format!("{command}: the parameters are an object, not {params}")) };
        self.kit.execute(&self.id, command, params, origin).map(|ran| ran.result.unwrap_or(Value::Null)).map_err(|error| said(&error))
    }

    /// The comments part a host keeps of the document just saved: what the kit lists to the editor.
    fn part(&mut self) -> Result<Value, String> {
        let list = self.run_as(Origin::User, "comment.list", json!({}))?;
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
        places(&mut |command, params| self.run_as(Origin::Agent, command, params))
    }

    fn run(&mut self, caller: CommentCaller, command: &str, params: Value) -> Result<Value, String> {
        let origin = match caller {
            CommentCaller::Agent => Origin::Agent,
            CommentCaller::Person => Origin::User,
        };
        self.run_as(origin, command, params)
    }

    fn set_role(&mut self, role: Role) -> Result<(), String> {
        let index = self.kit.position(&self.id).map_err(|error| said(&error))?;
        let open = self.kit.docs.get_mut(index).ok_or("the document is closed")?;
        (self.comments.role)(&mut open.doc, role);
        Ok(())
    }

    /// The selection a step's `on` makes (`context.set`), where the kit has one and the anchor names
    /// objects.
    fn select(&mut self, anchor: &Value) -> Result<(), String> {
        if let Some(ids) = anchor.get("ids").filter(|ids| ids.is_array()) {
            let _ = self.kit.context_set(&self.id, &Map::from_iter([("on".to_owned(), ids.clone())]));
        }
        Ok(())
    }

    /// Saves, closes and opens the file as a host does: what the kit lists to it is kept beside the
    /// file, and given back to a kit that takes it (`model.reconcileComments`).
    fn reopen(&mut self) -> Result<(), String> {
        self.kit.save(&self.id, None, None).map_err(|error| said(&error))?;
        let part = self.part()?;
        self.kit.close(&self.id, false).map_err(|error| said(&error))?;
        self.id = open(&mut self.kit, &self.workspace, self.comments.file).map_err(|errors| errors.join("; "))?;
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

/// Every word of an error its caller reads: the message, and the detail or the list of what is wrong.
fn said(error: &RpcError) -> String {
    match &error.data {
        Some(data) => format!("{} {data}", error.message),
        None => error.message.clone(),
    }
}

#[cfg(test)]
mod tests;
