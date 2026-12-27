//! What a host relies on when it takes steps back, with the steps of `conformance/edit.json`:
//!
//! - **Nothing unsaved after an undo to the save** (engine contract E4). A document undone back to what
//!   its file holds has no unsaved changes, one that differs from its file has some, and a save that
//!   was refused is no save. Kition's tools take a failed `<prefix>_run` back with `edit.undo` and see
//!   by this that the document is as it was (KHP A53). When a kit counts the undo as one more change,
//!   they close the document and read its file again, and the undo steps of the agent's earlier calls
//!   are lost.
//! - **A step of its own for each command** (Kit Process Protocol section 6), so taking back a failed
//!   call leaves the call before it in place and still to undo.
//! - **A host's change is no undo step** (origin `system`, KitModel M12a). What the person can undo and
//!   redo is as it was before it, their Undo takes back their own last step and their Redo puts it
//!   back, and the host's change stays through both (M12).
//!
//! A second edit has to be told from the first in what the document holds: the `other` steps of
//! `edit.json`, or without them its `steps` with one text or number another ([`others`]). Each is tried
//! where the check needs it, on a document of its own. Where none will do the check says that it was not
//! exercised, which is a failure: nothing is known then.
//!
//! What a person and a host write may be other commands than an agent's, or other names for the same
//! objects: a kit whose agent writes the whole file at once has no change of a host's beside it. Such a
//! package has an `editor` in `edit.json` with the `steps` and the `other` of those two.

use std::collections::BTreeMap;

use kition_kit_server::protocol::Origin;
use kition_kit_server::{ErrorReason, KitBackend, RpcError};
use serde_json::{Map, Value};

use super::{Package, Step, Workspace, detail, open, read};

/// What a document holds (`view.describe`).
type Content = Map<String, Value>;
/// Steps and who runs them.
type Run<'a> = (&'a [Step], Origin);

/// What a fresh document held before and after each run, and how many steps of each run changed it.
struct Ran {
    held: Vec<Content>,
    changed: Vec<usize>,
}

/// The file the package has, opened anew for each check.
struct Bench<'a, B: KitBackend> {
    kit: &'a mut B,
    workspace: &'a Workspace,
    basic: &'a str,
    bytes: Vec<u8>,
}

impl<B: KitBackend> Bench<'_, B> {
    /// `act` with a document of the file as the package has it.
    fn fresh<T>(&mut self, act: impl FnOnce(&mut Edited<'_, B>) -> T) -> Result<T, Vec<String>> {
        std::fs::write(self.workspace.root.join(self.basic), &self.bytes).map_err(|e| vec![format!("cannot write {}: {e}", self.basic)])?;
        let id = open(self.kit, self.workspace, self.basic)?;
        let mut document = Edited { kit: &mut *self.kit, id };
        let answer = act(&mut document);
        let _ = document.kit.close(&document.id, true);
        Ok(answer)
    }

    /// A fresh document through `runs`, one after the other; `None` when a step is refused.
    fn after(&mut self, runs: &[Run<'_>]) -> Result<Option<Ran>, Vec<String>> {
        self.fresh(|document| {
            let mut ran = Ran { held: vec![document.content().ok()?], changed: Vec::new() };
            for (steps, origin) in runs {
                ran.changed.push(document.run(steps, *origin).ok()?);
                ran.held.push(document.content().ok()?);
            }
            Some(ran)
        })
    }

    /// The second edit that runs after `steps` were saved, and leaves neither what the file holds then
    /// nor what it held before.
    fn second_call(&mut self, package: &Package) -> Result<Option<Vec<Step>>, Vec<String>> {
        for other in seconds(package.agents()) {
            let told_apart = self.fresh(|document| {
                let original = document.content().ok()?;
                document.run(&package.edit, Origin::Agent).ok()?;
                document.kit.save(&document.id, None, None).ok()?;
                let saved = document.content().ok()?;
                document.run(&other, Origin::Agent).ok()?;
                let now = document.content().ok()?;
                Some(now != saved && now != original)
            })?;
            if told_apart == Some(true) {
                return Ok(Some(other));
            }
        }
        Ok(None)
    }

    /// The second edit a host can make after the person's `steps` with each of the two to be seen in what
    /// both leave, and what the host's leaves alone.
    fn hosts_edit(&mut self, package: &Package) -> Result<Option<(Vec<Step>, Content)>, Vec<String>> {
        let (steps, _) = package.editors();
        for other in seconds(package.editors()) {
            let Some(host) = self.after(&[(other.as_slice(), Origin::System)])? else { continue };
            let Some(two) = self.after(&[(steps, Origin::User), (other.as_slice(), Origin::System)])? else { continue };
            let ([was, alone], [original, persons, both]) = (host.held.as_slice(), two.held.as_slice()) else { continue };
            // The host's steps do the same work in both documents, and neither edit hides the other.
            if host.changed[0] == two.changed[1]
                && alone != was
                && persons != original
                && alone != persons
                && ![original, persons, alone].contains(&both)
            {
                return Ok(Some((other, alone.clone())));
            }
        }
        Ok(None)
    }
}

/// An open document.
struct Edited<'a, B: KitBackend> {
    kit: &'a mut B,
    id: String,
}

impl<B: KitBackend> Edited<'_, B> {
    /// Runs the steps as `origin` and answers how many of them changed the document.
    fn run(&mut self, steps: &[Step], origin: Origin) -> Result<usize, RpcError> {
        let mut changed = 0;
        for (command, params) in steps {
            changed += usize::from(self.kit.execute(&self.id, command, params.clone(), origin)?.changed);
        }
        Ok(changed)
    }

    /// The steps as one call of the agent.
    fn call(&mut self, steps: &[Step]) -> Result<usize, String> {
        self.run(steps, Origin::Agent).map_err(|e| refused_again(&e))
    }

    /// Runs `edit.undo` as `origin`, `steps` times or until it takes nothing back, and answers how often it did.
    fn undo(&mut self, origin: Origin, steps: usize) -> usize {
        self.repeat("edit.undo", origin, steps)
    }

    fn repeat(&mut self, command: &str, origin: Origin, most: usize) -> usize {
        (0..most).take_while(|_| self.kit.execute(&self.id, command, Map::new(), origin).is_ok_and(|ran| ran.changed)).count()
    }

    fn save(&mut self) -> Result<(), String> {
        self.kit.save(&self.id, None, None).map_err(|e| format!("save failed: {}", detail(&e)))?;
        self.unsaved(false, "a document that was just saved has unsaved changes")
    }

    /// Fails with `otherwise` when one more `edit.undo` as `origin` changes the document.
    fn nothing_to_undo(&mut self, origin: Origin, otherwise: &str) -> Result<(), String> {
        let was = self.content()?;
        self.undo(origin, 1);
        if self.content()? == was { Ok(()) } else { Err(otherwise.to_owned()) }
    }

    /// What the document holds, without the editor's state (`view.describe`).
    fn content(&mut self) -> Result<Content, String> {
        self.kit.describe(&self.id).map(|described| described.state).map_err(|e| format!("view.describe failed: {}", detail(&e)))
    }

    /// Whether the person is offered Undo and Redo.
    fn offered(&mut self) -> Result<(bool, bool), String> {
        let document = self.kit.document(&self.id).map_err(|e| format!("the document could not be read: {}", detail(&e)))?;
        Ok((document.can_undo, document.can_redo))
    }

    /// Fails with `otherwise` unless the document has unsaved changes (`expected`) or has none.
    fn unsaved(&mut self, expected: bool, otherwise: &str) -> Result<(), String> {
        let document = self.kit.document(&self.id).map_err(|e| format!("the document could not be read: {}", detail(&e)))?;
        if document.dirty == expected { Ok(()) } else { Err(otherwise.to_owned()) }
    }
}

fn refused_again(error: &RpcError) -> String {
    format!("edit.json ran once and is refused when it runs again: {}", detail(error))
}

/// How many edits are tried to find one that can be told from the one of `edit.json`.
const TRIES: usize = 32;

/// The edits that may be the second one after `steps`: the package's `other`, or else `steps` varied, each
/// made when it is tried. A kit refuses those that name something else than what is there, and takes the
/// others.
fn seconds<'a>((steps, other): (&'a [Step], &'a [Step])) -> Box<dyn Iterator<Item = Vec<Step>> + 'a> {
    if other.is_empty() { Box::new(others(steps).take(TRIES)) } else { Box::new(std::iter::once(other.to_vec())) }
}

/// `steps` with one text or one number in their parameters another, each such edit in turn.
fn others(steps: &[Step]) -> impl Iterator<Item = Vec<Step>> + '_ {
    let text: Others = |leaf| leaf.as_str().map(|text| Value::from(format!("{text} 2"))).into_iter().collect();
    let number: Others = |leaf| match (leaf.as_i64(), leaf.as_f64()) {
        (Some(number), _) => vec![Value::from(number.saturating_add(1)), Value::from(number.saturating_mul(2))],
        (None, Some(number)) => vec![Value::from(number + 1.0), Value::from(number * 2.0)],
        (None, None) => Vec::new(),
    };
    // Another text first: another number may put the second edit where the first one is.
    [text, number].into_iter().flat_map(move |leaf| {
        steps.iter().enumerate().flat_map(move |(nth, (command, params))| {
            varied_members(params, leaf).map(move |params| {
                let mut steps = steps.to_vec();
                steps[nth] = (command.clone(), params);
                steps
            })
        })
    })
}

/// What stands in the place of one leaf of the parameters, each in turn.
type Others = fn(&Value) -> Vec<Value>;

/// `value` with one leaf replaced by each of what `leaf` answers for it, every leaf in turn. One is made
/// when it is asked for: each is a copy of all of `value`, which may hold thousands of numbers.
fn varied(value: &Value, leaf: Others) -> Box<dyn Iterator<Item = Value> + '_> {
    match value {
        Value::Array(items) => Box::new(items.iter().enumerate().flat_map(move |(at, item)| {
            varied(item, leaf).map(move |other| {
                let mut items = items.clone();
                items[at] = other;
                Value::Array(items)
            })
        })),
        Value::Object(members) => Box::new(varied_members(members, leaf).map(Value::Object)),
        value => Box::new(leaf(value).into_iter()),
    }
}

/// [`varied`] for the members of an object.
fn varied_members(members: &Map<String, Value>, leaf: Others) -> impl Iterator<Item = Map<String, Value>> + '_ {
    members.iter().flat_map(move |(name, member)| {
        varied(member, leaf).map(move |other| {
            let mut members = members.clone();
            members.insert(name.clone(), other);
            members
        })
    })
}

pub(super) fn undo<B: KitBackend>(package: &Package, kit: &mut B, workspace: &Workspace) -> Result<(), Vec<String>> {
    let basic = package.basic()?;
    let (steps, _) = package.agents();
    let mut bench = Bench { kit, workspace, basic, bytes: read(&workspace.root.join(basic))? };
    // `act` tells of an edit that is missing, is refused or leaves the document as it was.
    if bench.after(&[(steps, Origin::Agent)])?.is_none_or(|ran| ran.held[0] == ran.held[1]) {
        return Ok(());
    }
    // The host gave this handle to read only: a save to it is refused after the kit made the bytes.
    let read_only = workspace.folder.read_only(basic).map_err(|e| vec![format!("cannot grant {basic}: {}", e.message)])?;
    let mut failures = Vec::new();
    // Whether each command was found to be an undo step of its own, or not found not to be.
    let mut one_by_one = true;
    match bench.fresh(|document| back_to_the_save(document, steps, &read_only))? {
        // The second measures by what was saved, which the first checks.
        Ok(()) => match bench.second_call(package)? {
            Some(other) => {
                let failure = bench.fresh(|document| call_by_call(document, steps, &other))?.err();
                one_by_one = failure.is_none();
                failures.extend(failure);
            }
            None => failures.push(format!(
                "not exercised: no second edit was found that changes the document after `edit.json` ran and was saved, so nothing shows that \
                 `edit.undo` takes back one call of the agent at a time (A53): {GIVE_OTHER}"
            )),
        },
        Err(failure) => failures.push(failure),
    }
    // A kit that cannot keep a host's change out of its undo steps refuses it.
    let (steps, _) = package.editors();
    let refused = |e: RpcError| e.code == ErrorReason::CommandDisabled.code();
    if !bench.fresh(|document| document.run(steps, Origin::System).is_err_and(refused))? {
        match bench.fresh(|document| hosts_change_alone(document, steps))? {
            // What follows takes back the person's steps one by one.
            Ok(()) if one_by_one => match bench.hosts_edit(package)? {
                Some((other, alone)) => {
                    failures.extend(bench.fresh(|document| hosts_change_before_a_redo(document, steps, &other))?.err());
                    failures.extend(bench.fresh(|document| hosts_change_after_the_persons(document, steps, &other, &alone))?.err());
                }
                None => failures.push(format!(
                    "not exercised: no host's change (origin `system`) was found that can be told from the person's own step beside it, so nothing \
                     shows that the person's `edit.undo` takes back theirs and leaves the host's (M12): {GIVE_OTHER}; where a person \
                     and a host write otherwise than an agent, an `editor` with the `steps` and `other` of those two"
                )),
            },
            Ok(()) => {}
            Err(failure) => failures.push(failure),
        }
    }
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// What a package does about a check that was not exercised.
const GIVE_OTHER: &str = "give conformance/edit.json an `other`, steps that write something else than its `steps` do";

/// Save, change, undo: nothing is unsaved. Change again, or undo past the save: something is.
fn back_to_the_save<B: KitBackend>(document: &mut Edited<'_, B>, steps: &[Step], read_only: &str) -> Result<(), String> {
    document.save()?;
    let changed = document.call(steps)?;
    document.unsaved(true, "a change after a save left no unsaved changes")?;
    if document.kit.save(&document.id, Some(read_only), None).is_ok() {
        return Err("a file the host gave to read only was written".to_owned());
    }
    document.unsaved(true, "a save that was refused left no unsaved changes: only `mark_saved` says that the file holds them")?;
    if document.undo(Origin::Agent, changed) == 0 {
        return Err("`edit.undo` as the agent takes back nothing of the agent's own change".to_owned());
    }
    document.unsaved(
        false,
        "`edit.undo` took back every change since the save, and the document still has unsaved changes: \
         compare it with what was saved, an undo is no new change (A53)",
    )?;
    let changed = document.call(steps)?;
    document.unsaved(true, "a change after an undo back to the save left no unsaved changes")?;
    document.save()?;
    if document.undo(Origin::Agent, changed) == 0 {
        return Err("after a save `edit.undo` takes back nothing of what was changed before it".to_owned());
    }
    document.unsaved(true, "`edit.undo` took back a change the file holds, and the document has no unsaved changes")
}

/// A call, a save and another call that is taken back as the tools take back a failed one: what the
/// file holds is there again, with nothing unsaved, and the agent's next `edit.undo` takes back the
/// first call although the file holds it.
fn call_by_call<B: KitBackend>(document: &mut Edited<'_, B>, steps: &[Step], other: &[Step]) -> Result<(), String> {
    document.save()?;
    let original = document.content()?;
    let first = document.call(steps)?;
    document.save()?;
    let saved = document.content()?;
    let second = document.call(other)?;
    document.undo(Origin::Agent, second);
    let content = document.content()?;
    if content == original {
        return Err("undoing the agent's last call took back the call before it too: each command is an undo step of its own".to_owned());
    }
    if content != saved {
        return Err("undoing every step of the agent's last call did not leave the document as it was before that call".to_owned());
    }
    document.unsaved(false, "the agent's last call was undone back to the save, and the document still has unsaved changes (A53)")?;
    document.undo(Origin::Agent, first);
    if document.content()? != original {
        return Err("after the agent's last call was undone back to the save, `edit.undo` did not take back the call before it (A53)".to_owned());
    }
    document.unsaved(true, "`edit.undo` took back a call the file holds, and the document has no unsaved changes")
}

/// Runs `steps` as a host's (origin `system`), which moves nothing of what the person is offered.
fn hosts_change<B: KitBackend>(document: &mut Edited<'_, B>, steps: &[Step]) -> Result<(), String> {
    let (offered, was) = (document.offered()?, document.content()?);
    document.run(steps, Origin::System).map_err(|e| format!("a host's change (origin `system`) is refused: {}", detail(&e)))?;
    if document.content()? == was {
        return Err("a host's change (origin `system`) left the document as it was, which the agent's changes".to_owned());
    }
    let now = document.offered()?;
    if now != offered {
        return Err(format!(
            "a host's change (origin `system`) is no undo step of the person (M12a), but it moved what they are offered: \
             canUndo was {} and is {}, canRedo was {} and is {}",
            offered.0, now.0, offered.1, now.1
        ));
    }
    Ok(())
}

/// A host's change in a document nobody else changed: there is nothing to undo.
fn hosts_change_alone<B: KitBackend>(document: &mut Edited<'_, B>, steps: &[Step]) -> Result<(), String> {
    hosts_change(document, steps)?;
    document.nothing_to_undo(
        Origin::User,
        "the person's `edit.undo` took back a host's change (origin `system`), which is no undo step of theirs (M12a)",
    )?;
    document.nothing_to_undo(
        Origin::Agent,
        "the agent's `edit.undo` took back a host's change (origin `system`), which is no undo step of the agent's (M12a)",
    )
}

/// A host's change after the person took their own steps back: they are still offered to put them there again.
fn hosts_change_before_a_redo<B: KitBackend>(document: &mut Edited<'_, B>, steps: &[Step], other: &[Step]) -> Result<(), String> {
    let original = document.content()?;
    let own = document.run(steps, Origin::User).map_err(|e| refused_again(&e))?;
    document.undo(Origin::User, own);
    if document.content()? != original {
        return Err("the person's `edit.undo` did not take back their own steps".to_owned());
    }
    hosts_change(document, other)
}

/// A host's change after the person's steps: it stays, and it alone, while the person takes their own steps
/// back, and their redo puts those there again. `alone` is what the host's change leaves in the file.
fn hosts_change_after_the_persons<B: KitBackend>(
    document: &mut Edited<'_, B>,
    steps: &[Step],
    other: &[Step],
    alone: &Content,
) -> Result<(), String> {
    let original = document.content()?;
    let own = document.run(steps, Origin::User).map_err(|e| refused_again(&e))?;
    let persons = document.content()?;
    hosts_change(document, other)?;
    let both = document.content()?;

    let undone = document.undo(Origin::User, own);
    let left = document.content()?;
    if left == original {
        return Err(
            "the person's `edit.undo` took a host's change (origin `system`) back with their own step: a later change of another stays (M12)"
                .to_owned(),
        );
    }
    if left == persons {
        return Err("the person's `edit.undo` took back a host's change (origin `system`) in place of their own step (M12a)".to_owned());
    }
    if left == both {
        return Err(format!(
            "the person's `edit.undo` took back nothing of their own step after a host's change (origin `system`) (M12). If both write the same \
             value, {GIVE_OTHER}"
        ));
    }
    if !is_the_hosts_alone(&left, alone, &both, &original) {
        return Err(
            "the person's `edit.undo` after a host's change (origin `system`) did not leave what the host's change alone leaves: it takes back \
             their own step, all of it and nothing else (M12)"
                .to_owned(),
        );
    }
    document.nothing_to_undo(
        Origin::User,
        "the person's `edit.undo` took back their own steps and then a host's change (origin `system`), which is no undo step of theirs (M12a)",
    )?;
    if document.repeat("edit.redo", Origin::User, undone) < undone || document.content()? != both {
        return Err(
            "the person's `edit.redo` did not put back what their `edit.undo` took after a host's change (origin `system`), and that alone (M12)"
                .to_owned(),
        );
    }
    Ok(())
}

/// Whether `left` is what a host's change leaves `alone`. A value the change wrote itself may be another
/// one: a new object's id, name or number may come from what was there, and the person's step was there. It is
/// the one that `both` has then, and `original` had none of it.
fn is_the_hosts_alone(left: &Content, alone: &Content, both: &Content, original: &Content) -> bool {
    if left == alone {
        return true;
    }
    let [left, alone, both, original] = [left, alone, both, original].map(|content| {
        let mut leaves = Leaves::new();
        members(content, "", &mut leaves);
        leaves
    });
    let (more, fewer) = (beyond(&left, &alone), beyond(&alone, &left));
    let count = |leaves: &[(&Leaf, usize)]| leaves.iter().map(|(_, times)| times).sum::<usize>();
    !more.is_empty()
        && count(&more) == count(&fewer)
        && more.iter().all(|(leaf, _)| both.contains_key(*leaf))
        && fewer.iter().all(|(leaf, _)| !original.contains_key(*leaf))
}

/// Where a value is, without its place in a list, and the value.
type Leaf = (String, String);
/// The values of a document and how often each is there.
type Leaves = BTreeMap<Leaf, usize>;

fn members(content: &Content, path: &str, into: &mut Leaves) {
    for (name, member) in content {
        leaves(member, &format!("{path}/{name}"), into);
    }
}

fn leaves(value: &Value, path: &str, into: &mut Leaves) {
    match value {
        Value::Array(items) if !items.is_empty() => items.iter().for_each(|item| leaves(item, &format!("{path}/-"), into)),
        Value::Object(content) if !content.is_empty() => members(content, path, into),
        value => *into.entry((path.to_owned(), value.to_string())).or_default() += 1,
    }
}

/// The values `all` has more often than `than`, and how much more often.
fn beyond<'a>(all: &'a Leaves, than: &Leaves) -> Vec<(&'a Leaf, usize)> {
    let more =
        |(leaf, times): (&'a Leaf, &usize)| Some((leaf, times.checked_sub(than.get(leaf).copied().unwrap_or(0))?)).filter(|(_, more)| *more > 0);
    all.iter().filter_map(more).collect()
}

#[cfg(test)]
mod tests;
