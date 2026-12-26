//! [`check_comments`]: the seven comment commands as an agent runs them, in every kit alike
//! (KitCommon CM-C2a, CM-C4, CM-C5, CM-C12).

use serde_json::{Map, Value, json};

use crate::comments::{COMMENT, Role, THREAD};

/// Who runs a command in [`check_comments`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommentCaller {
    /// An agent, as Kition's tools run its steps.
    Agent,
    /// The person the document is open for, through the kit's own editor: another author than the
    /// agent.
    Person,
}

/// How what an anchor is on goes from the document.
#[derive(Clone, Debug)]
pub enum Orphan {
    /// These commands of an agent delete it, in order: the thread is then `orphaned` (CM-C4).
    After(Vec<(String, Value)>),
    /// It cannot, or its comments go with it in the kit's format: why.
    Never(&'static str),
}

/// Where [`check_comments`] puts its threads in the document.
#[derive(Clone, Debug)]
pub struct CommentPlaces {
    /// An anchor as an agent writes it.
    pub anchor: Value,
    /// An anchor at another place, which `comment.move` gives the thread.
    pub elsewhere: Value,
    /// `anchor` as the kit's own editor sends it, where that is another form (ticks for seconds, a
    /// number for a typed id). `None`: the same.
    pub editor: Option<Value>,
    /// How what `anchor` is on goes.
    pub orphan: Orphan,
}

/// A document of a kit, as [`check_comments`] drives it.
pub trait CommentKit {
    /// The places of this document, made first where it has none.
    fn places(&mut self) -> Result<CommentPlaces, String>;
    /// Runs a command: its answer as the caller gets it (`null` for none), or the refusal with every
    /// word the caller reads.
    fn run(&mut self, caller: CommentCaller, command: &str, params: Value) -> Result<Value, String>;
    /// What the person may do with comments from now on, and so their agent.
    fn set_role(&mut self, role: Role) -> Result<(), String>;
    /// Selects what `anchor` is on, as a person does in the editor; nothing in a kit without a
    /// selection. An agent's `comment.add` must not use it.
    fn select(&mut self, _anchor: &Value) -> Result<(), String> {
        Ok(())
    }
    /// Saves the document and opens its file again, with the comments the host keeps beside it.
    fn reopen(&mut self) -> Result<(), String>;
    /// Whether a comment write is a step an undo takes back. `false`: the kit keeps its comments out
    /// of the undo history, and an undo leaves them.
    fn undoes(&self) -> bool {
        true
    }
}

/// Checks the seven comment commands from an agent's side, on a fresh document for each part:
///
/// - **answers**: `comment.list` answers `{ "threads": [...] }`, `comment.add` and `comment.reply`
///   `{ "id": … }`, the other four `{}`, and nothing else; every id is `thread:…` or `comment:…`;
/// - **refusals**: `comment.add` without `anchor`, also with something selected; another form of a
///   command (`comment` beside `id`, `thread`, `ids`, no `id`, an id without its prefix), each naming
///   the right one; and `author`, `name` and `created`, which are a person's. Nothing is written;
/// - **delete**: a comment by its own id leaves the others, the first one too; the thread goes with its
///   last comment, or whole by its own id;
/// - **rights** (CM-C12): whoever may edit changes no other author's words, and may delete them; one
///   who may only comment deletes and moves their own alone; one who may only view writes nothing;
/// - **reopen**: the threads are there after a save and an open, and take a reply;
/// - **undo**: an agent's undo takes back the agent's own comment and brings back what it deleted;
/// - **orphan**: a thread whose place is gone is listed with its comments, `orphaned`, and answered.
///
/// `kition_headless::comments_ready::check` runs it on a kit's headless executable: a kit calls that
/// one. Returns every failure, each with the part it is of.
pub fn check_comments<K: CommentKit>(mut fresh: impl FnMut() -> Result<K, String>) -> Result<(), Vec<String>> {
    type Part<K> = fn(&mut Talk<K>) -> Result<(), String>;
    let parts: [(&str, Part<K>); 10] = [
        ("answers", Talk::answers),
        ("refusals", Talk::refusals),
        ("delete", Talk::delete),
        ("rights of an editor", Talk::rights_of_an_editor),
        ("rights of a commenter", Talk::rights_of_a_commenter),
        ("rights of a commenter over their own", Talk::own_threads_of_a_commenter),
        ("rights of a viewer", Talk::rights_of_a_viewer),
        ("reopen", Talk::reopen),
        ("undo", Talk::undo),
        ("orphan", Talk::orphan),
    ];
    let mut failures = Vec::new();
    for (name, part) in parts {
        let run = fresh().and_then(|mut kit| {
            let places = kit.places().map_err(|error| format!("no place for a comment: {error}"))?;
            let mut talk = Talk { kit, places, failures: Vec::new() };
            let stopped = part(&mut talk).err();
            Ok(talk.failures.into_iter().chain(stopped).collect::<Vec<_>>())
        });
        let found = run.unwrap_or_else(|error| vec![error]);
        failures.extend(found.into_iter().map(|failure| format!("{name}: {failure}")));
    }
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// The words of CM-C12's refusals: someone else's comment, and a document open to view only.
const ONLY_ITS_AUTHOR: &str = "only its author";
const READ_ONLY: &str = "read-only";

use CommentCaller::{Agent, Person};

/// One document, its places, and what was wrong so far.
struct Talk<K> {
    kit: K,
    places: CommentPlaces,
    failures: Vec<String>,
}

impl<K: CommentKit> Talk<K> {
    fn answers(&mut self) -> Result<(), String> {
        let (anchor, elsewhere) = (self.places.anchor.clone(), self.places.elsewhere.clone());
        let thread = self.made("comment.add", json!({ "anchor": anchor, "body": "First words" }), THREAD)?;
        let first = self.thread(&thread)?;
        self.expect(words(&first) == ["First words"], || format!("the new thread holds {first}, not its one comment"));
        self.expect(first["resolved"] == false, || format!("a new thread is not open: {first}"));
        self.expect(first.get("orphaned").is_none_or(|orphaned| orphaned == false), || format!("a new thread is orphaned: {first}"));

        let reply = self.made("comment.reply", json!({ "id": thread, "body": "An answer" }), COMMENT)?;
        let replied = self.thread(&thread)?;
        self.expect(words(&replied) == ["First words", "An answer"], || format!("after the reply the thread holds {replied}"));
        self.expect(replied["comments"][1]["id"] == json!(reply), || format!("comment.reply answered {reply}, which is not the reply of {replied}"));

        self.done("comment.edit", json!({ "id": reply, "body": "A better answer" }))?;
        let edited = self.thread(&thread)?;
        self.expect(words(&edited) == ["First words", "A better answer"], || format!("after the edit the thread holds {edited}"));

        self.done("comment.resolve", json!({ "id": thread }))?;
        let resolved = self.thread(&thread)?;
        self.expect(resolved["resolved"] == true, || format!("comment.resolve left the thread open: {resolved}"));
        let open = self.list(json!({ "resolved": false }))?;
        self.expect(find(&open, &thread).is_none(), || "comment.list {resolved: false} lists a resolved thread".into());
        let nobodys = self.list(json!({ "author": "person:nobody" }))?;
        self.expect(nobodys.is_empty(), || "comment.list {author} lists a thread that author did not write in".into());
        self.done("comment.resolve", json!({ "id": thread, "resolved": false }))?;
        let again = self.thread(&thread)?;
        self.expect(again["resolved"] == false, || format!("comment.resolve {{resolved: false}} left the thread resolved: {again}"));

        self.done("comment.move", json!({ "id": thread, "anchor": elsewhere }))?;
        let moved = self.thread(&thread)?;
        self.expect(moved["anchor"] != first["anchor"], || format!("comment.move left the anchor as it was: {}", moved["anchor"]));
        self.expect(words(&moved) == words(&edited), || format!("comment.move changed the comments: {moved}"));

        self.done("comment.delete", json!({ "id": thread }))?;
        let left = self.list(json!({}))?;
        self.expect(find(&left, &thread).is_none(), || "comment.delete left the thread".into());
        Ok(())
    }

    fn refusals(&mut self) -> Result<(), String> {
        let (anchor, elsewhere) = (self.places.anchor.clone(), self.places.elsewhere.clone());
        self.kit.select(&anchor).map_err(|error| format!("cannot select what the anchor is on: {error}"))?;
        self.refused("comment.add", json!({ "body": "Where?" }), "anchor")?;

        let thread = self.made("comment.add", json!({ "anchor": anchor, "body": "First words" }), THREAD)?;
        let reply = self.made("comment.reply", json!({ "id": thread, "body": "An answer" }), COMMENT)?;
        self.kit.select(&anchor).map_err(|error| format!("cannot select what the anchor is on: {error}"))?;
        // The object a command acts on is `id`, always given and spelled with its type.
        for (command, params) in [
            ("comment.reply", json!({ "body": "x" })),
            ("comment.reply", json!({ "thread": thread, "body": "x" })),
            ("comment.edit", json!({ "id": thread, "comment": reply, "body": "x" })),
            ("comment.edit", json!({ "body": "x" })),
            ("comment.resolve", json!({})),
            ("comment.move", json!({ "anchor": elsewhere })),
            ("comment.delete", json!({})),
            ("comment.delete", json!({ "ids": [reply] })),
            ("comment.delete", json!({ "id": thread, "comment": reply })),
        ] {
            self.refused(command, params, "id")?;
        }
        let bare = |id: &str| id.split_once(':').map_or(id, |(_, bare)| bare).to_owned();
        for (command, params, prefix) in [
            ("comment.reply", json!({ "id": bare(&thread), "body": "x" }), THREAD),
            ("comment.reply", json!({ "id": reply, "body": "x" }), THREAD),
            ("comment.resolve", json!({ "id": bare(&thread) }), THREAD),
            ("comment.move", json!({ "id": bare(&thread), "anchor": elsewhere }), THREAD),
            ("comment.edit", json!({ "id": bare(&reply), "body": "x" }), COMMENT),
            ("comment.edit", json!({ "id": thread, "body": "x" }), COMMENT),
            ("comment.delete", json!({ "id": bare(&reply) }), COMMENT),
        ] {
            self.refused(command, params, prefix)?;
        }
        self.refused("comment.move", json!({ "id": thread }), "anchor")?;
        // Who a comment is by and when is not an agent's to say (CM-C5).
        for (key, value) in [("author", "person:somebody"), ("name", "Somebody Else"), ("created", "2020-01-01T00:00:00Z")] {
            let with = |mut params: Map<String, Value>| {
                params.insert(key.to_owned(), json!(value));
                Value::Object(params)
            };
            let add = Map::from_iter([("anchor".to_owned(), elsewhere.clone()), ("body".to_owned(), json!("x"))]);
            let answer = Map::from_iter([("id".to_owned(), json!(thread)), ("body".to_owned(), json!("x"))]);
            self.refused("comment.add", with(add), key)?;
            self.refused("comment.reply", with(answer), key)?;
        }
        Ok(())
    }

    fn delete(&mut self) -> Result<(), String> {
        let theirs = self.persons_thread("The person's words")?;
        let thread = text(&theirs, "id");
        let reply = self.made("comment.reply", json!({ "id": thread, "body": "The agent's answer" }), COMMENT)?;
        self.done("comment.delete", json!({ "id": theirs["comments"][0]["id"] }))?;
        let left = self.thread(&thread).map_err(|error| format!("deleting the first comment took the thread with its replies: {error}"))?;
        self.expect(words(&left) == ["The agent's answer"], || format!("deleting the first comment by its own id left {left}, not the reply alone"));
        self.done("comment.delete", json!({ "id": reply }))?;
        let none = self.list(json!({}))?;
        self.expect(find(&none, &thread).is_none(), || "a thread without a comment is still listed after its last one was deleted".into());
        Ok(())
    }

    fn rights_of_an_editor(&mut self) -> Result<(), String> {
        let theirs = self.persons_thread("The person's words")?;
        let (thread, comment) = (text(&theirs, "id"), theirs["comments"][0]["id"].clone());
        self.made("comment.reply", json!({ "id": thread, "body": "The agent's answer" }), COMMENT)?;
        self.refused("comment.edit", json!({ "id": comment, "body": "Not what they wrote" }), ONLY_ITS_AUTHOR)?;
        self.done("comment.move", json!({ "id": thread, "anchor": self.places.elsewhere }))?;
        self.done("comment.delete", json!({ "id": thread }))?;
        let left = self.list(json!({}))?;
        self.expect(find(&left, &thread).is_none(), || "comment.delete left the person's thread, which one who may edit deletes".into());
        Ok(())
    }

    fn rights_of_a_commenter(&mut self) -> Result<(), String> {
        let theirs = self.persons_thread("The person's words")?;
        let (thread, comment) = (text(&theirs, "id"), theirs["comments"][0]["id"].clone());
        self.kit.set_role(Role::Comment)?;
        let reply = self.made("comment.reply", json!({ "id": thread, "body": "The agent's answer" }), COMMENT)?;
        self.done("comment.edit", json!({ "id": reply, "body": "A better answer" }))?;
        self.done("comment.resolve", json!({ "id": thread }))?;
        for (command, params) in [
            ("comment.edit", json!({ "id": comment, "body": "Not what they wrote" })),
            ("comment.delete", json!({ "id": comment })),
            ("comment.delete", json!({ "id": thread })),
            ("comment.move", json!({ "id": thread, "anchor": self.places.elsewhere })),
        ] {
            self.refused(command, params, ONLY_ITS_AUTHOR)?;
        }
        self.done("comment.delete", json!({ "id": reply }))?;
        let left = self.thread(&thread)?;
        self.expect(words(&left) == ["The person's words"], || format!("a commenter's own reply is deleted alone: {left}"));
        Ok(())
    }

    fn own_threads_of_a_commenter(&mut self) -> Result<(), String> {
        let (anchor, elsewhere) = (self.places.anchor.clone(), self.places.elsewhere.clone());
        self.kit.set_role(Role::Comment)?;
        let thread = self.made("comment.add", json!({ "anchor": anchor, "body": "The agent's words" }), THREAD)?;
        self.done("comment.move", json!({ "id": thread, "anchor": elsewhere }))?;
        self.done("comment.delete", json!({ "id": thread }))?;
        let left = self.list(json!({}))?;
        self.expect(find(&left, &thread).is_none(), || "comment.delete left the commenter's own thread".into());
        Ok(())
    }

    fn rights_of_a_viewer(&mut self) -> Result<(), String> {
        let (anchor, elsewhere) = (self.places.anchor.clone(), self.places.elsewhere.clone());
        let thread = self.made("comment.add", json!({ "anchor": anchor, "body": "The agent's words" }), THREAD)?;
        let comment = self.thread(&thread)?["comments"][0]["id"].clone();
        self.kit.set_role(Role::View)?;
        for (command, params) in [
            ("comment.add", json!({ "anchor": elsewhere, "body": "x" })),
            ("comment.reply", json!({ "id": thread, "body": "x" })),
            ("comment.edit", json!({ "id": comment, "body": "x" })),
            ("comment.resolve", json!({ "id": thread })),
            ("comment.move", json!({ "id": thread, "anchor": elsewhere })),
            ("comment.delete", json!({ "id": thread })),
        ] {
            self.refused(command, params, READ_ONLY)?;
        }
        Ok(())
    }

    fn reopen(&mut self) -> Result<(), String> {
        let (anchor, elsewhere) = (self.places.anchor.clone(), self.places.elsewhere.clone());
        let resolved = self.made("comment.add", json!({ "anchor": anchor, "body": "A resolved thread" }), THREAD)?;
        self.made("comment.reply", json!({ "id": resolved, "body": "Its answer" }), COMMENT)?;
        self.done("comment.resolve", json!({ "id": resolved }))?;
        self.made("comment.add", json!({ "anchor": elsewhere, "body": "An open thread" }), THREAD)?;
        self.kit.reopen().map_err(|error| format!("cannot save and open again: {error}"))?;
        // A file may number its threads anew: they are found by their words.
        let threads = self.list(json!({}))?;
        for (said, resolved) in [(&["A resolved thread", "Its answer"][..], true), (&["An open thread"][..], false)] {
            let Some(thread) = threads.iter().find(|thread| words(thread) == said) else {
                self.failures.push(format!("the thread {said:?} is not there after a save and an open: {}", json!(threads)));
                continue;
            };
            self.expect(thread["resolved"] == resolved, || {
                format!("the thread {said:?} was resolved: {resolved}, and is not after an open: {thread}")
            });
            self.expect(thread.get("orphaned").is_none_or(|orphaned| orphaned == false), || format!("the thread {said:?} lost its place: {thread}"));
            self.made("comment.reply", json!({ "id": thread["id"], "body": "Later" }), COMMENT)?;
        }
        Ok(())
    }

    fn undo(&mut self) -> Result<(), String> {
        let undoes = self.kit.undoes();
        let theirs = text(&self.persons_thread("The person's words")?, "id");
        let own = self.made("comment.add", json!({ "anchor": self.places.elsewhere, "body": "The agent's words" }), THREAD)?;
        // In a kit that keeps comments out of the undo history there may be nothing to undo.
        let undone = self.kit.run(Agent, "edit.undo", json!({}));
        if undoes {
            undone.map_err(|error| format!("edit.undo after comment.add: {error}"))?;
        }
        let left = self.list(json!({}))?;
        self.expect(find(&left, &own).is_some() != undoes, || match undoes {
            true => "an undo left the comment the agent had just written".into(),
            false => "an undo took a comment, which the kit keeps out of the undo history".into(),
        });
        self.expect(find(&left, &theirs).is_some(), || "the agent's undo took the person's thread".into());
        if undoes {
            self.done("comment.delete", json!({ "id": theirs }))?;
            self.kit.run(Agent, "edit.undo", json!({})).map_err(|error| format!("edit.undo after comment.delete: {error}"))?;
            let back = self.list(json!({}))?;
            self.expect(back.iter().any(|thread| words(thread) == ["The person's words"]), || {
                format!("an undo did not bring back the thread the agent deleted: {}", json!(back))
            });
        }
        Ok(())
    }

    fn orphan(&mut self) -> Result<(), String> {
        let steps = match self.places.orphan.clone() {
            Orphan::After(steps) if !steps.is_empty() => steps,
            Orphan::Never(why) if !why.trim().is_empty() => return Ok(()),
            _ => return Err("the kit neither names the steps that delete what its anchor is on, nor says why there are none".into()),
        };
        let theirs = text(&self.persons_thread("The person's words")?, "id");
        for (command, params) in steps {
            self.kit.run(Agent, &command, params).map_err(|error| format!("{command}, to delete what the anchor is on: {error}"))?;
        }
        let thread = self.thread(&theirs).map_err(|error| format!("the thread went with its place: {error}"))?;
        self.expect(words(&thread) == ["The person's words"], || format!("a thread whose place is gone lost its words: {thread}"));
        self.expect(thread["orphaned"] == true, || format!("a thread whose place is gone is not `orphaned`: {thread}"));
        self.made("comment.reply", json!({ "id": theirs, "body": "It was on what is gone" }), COMMENT)?;
        Ok(())
    }

    /// A thread the person started at `anchor`, as an agent lists it. The answer of the editor's path
    /// is the kit's own, so the thread is found by its words.
    fn persons_thread(&mut self, body: &str) -> Result<Value, String> {
        let anchor = self.places.editor.clone().unwrap_or_else(|| self.places.anchor.clone());
        self.kit.run(Person, "comment.add", json!({ "anchor": anchor, "body": body })).map_err(|error| format!("a person's comment.add: {error}"))?;
        let threads = self.list(json!({}))?;
        threads.into_iter().find(|thread| words(thread) == [body]).ok_or_else(|| "a person's comment is not listed to an agent".into())
    }

    /// The threads `comment.list` answers, each of the one shape. Another shape ends the part: an
    /// empty list read from it would pass what follows.
    fn list(&mut self, params: Value) -> Result<Vec<Value>, String> {
        let answer = self.kit.run(Agent, "comment.list", params).map_err(|error| format!("comment.list: {error}"))?;
        let only = answer.as_object().is_some_and(|members| members.len() == 1);
        let Some(threads) = answer["threads"].as_array().filter(|_| only) else {
            return Err(format!("comment.list answers {}, not {{\"threads\": [...]}}", short(&answer)));
        };
        for thread in threads {
            let is = |value: &Value, prefix: &str| value.as_str().is_some_and(|id| id.len() > prefix.len() && id.starts_with(prefix));
            let comments = thread["comments"].as_array().filter(|comments| !comments.is_empty());
            let right = is(&thread["id"], THREAD)
                && thread["anchor"].is_object()
                && thread["resolved"].is_boolean()
                && thread.get("orphaned").is_none_or(Value::is_boolean)
                && comments.is_some_and(|comments| {
                    comments.iter().all(|comment| is(&comment["id"], COMMENT) && comment["author"].is_string() && comment["body"].is_string())
                });
            if !right {
                return Err(format!(
                    "comment.list answers the thread {}, not {{id: \"thread:…\", anchor, resolved, comments: [{{id: \"comment:…\", author, body}}]}}",
                    short(thread)
                ));
            }
        }
        Ok(threads.clone())
    }

    fn thread(&mut self, id: &str) -> Result<Value, String> {
        find(&self.list(json!({}))?, id).cloned().ok_or_else(|| format!("{id} is not listed"))
    }

    /// Runs a command that makes a thread or a comment and answers its id: `{ "id": "<prefix>…" }`.
    fn made(&mut self, command: &str, params: Value, prefix: &str) -> Result<String, String> {
        let answer = self.kit.run(Agent, command, params.clone()).map_err(|error| format!("{command} {params}: {error}"))?;
        let only = answer.as_object().is_some_and(|members| members.len() == 1);
        match answer["id"].as_str().filter(|id| only && id.len() > prefix.len() && id.starts_with(prefix)) {
            Some(id) => Ok(id.to_owned()),
            None => Err(format!("{command} answers {}, not {{\"id\": \"{prefix}…\"}}", short(&answer))),
        }
    }

    /// Runs a command that answers `{}`.
    fn done(&mut self, command: &str, params: Value) -> Result<(), String> {
        let answer = self.kit.run(Agent, command, params.clone()).map_err(|error| format!("{command} {params}: {error}"))?;
        self.expect(answer == json!({}), || format!("{command} answers {}, not {{}}", short(&answer)));
        Ok(())
    }

    /// Runs a command that is refused in words that hold `says`, and leaves every thread as it was.
    fn refused(&mut self, command: &str, params: Value, says: &str) -> Result<(), String> {
        let before = self.list(json!({}))?;
        match self.kit.run(Agent, command, params.clone()) {
            Ok(answer) => self.failures.push(format!("{command} {params} ran and answered {}: it is refused, naming {says:?}", short(&answer))),
            Err(error) => self.expect(names(&error, says), || format!("{command} {params} is refused without naming {says:?}: {error}")),
        }
        let after = self.list(json!({}))?;
        self.expect(before == after, || format!("{command} {params} left {}, which was {}", short(&json!(after)), short(&json!(before))));
        Ok(())
    }

    fn expect(&mut self, holds: bool, otherwise: impl FnOnce() -> String) {
        if !holds {
            self.failures.push(otherwise());
        }
    }
}

/// Whether the refusal `error` holds `says`; a parameter's name as a word of its own (`id`, not
/// `invalid`).
fn names(error: &str, says: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    error.match_indices(says).any(|(at, _)| {
        let (before, after) = (error[..at].chars().next_back(), error[at + says.len()..].chars().next());
        !(word(says.chars().next()) && word(before)) && !(word(says.chars().next_back()) && word(after))
    })
}

fn find<'a>(threads: &'a [Value], id: &str) -> Option<&'a Value> {
    threads.iter().find(|thread| thread["id"] == id)
}

/// The texts of a thread's comments, in order.
fn words(thread: &Value) -> Vec<&str> {
    thread["comments"].as_array().into_iter().flatten().filter_map(|comment| comment["body"].as_str()).collect()
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

/// `value` as it reads in a failure: its beginning.
fn short(value: &Value) -> String {
    let text = value.to_string();
    match text.char_indices().nth(400) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text,
    }
}

#[cfg(test)]
#[path = "comments_tests.rs"]
mod tests;
