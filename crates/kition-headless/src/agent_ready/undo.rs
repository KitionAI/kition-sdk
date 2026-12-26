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
//! Where one edit must be told from another, the second has one text or number in its parameters that
//! is not the first's ([`others`]), and what the document holds is compared.

use kition_kit_server::protocol::Origin;
use kition_kit_server::{ErrorReason, KitBackend, RpcError};
use serde_json::{Map, Value};

use super::{Package, Workspace, detail, open, read, state};

/// A command and its parameters.
type Step = (String, Map<String, Value>);

/// An open document and the steps of `edit.json`.
struct Edited<'a, B: KitBackend> {
    kit: &'a mut B,
    id: String,
    steps: &'a [Step],
    /// Steps whose effect can be told from that of `steps`; `None` when the kit takes none.
    other: Option<&'a [Step]>,
}

impl<B: KitBackend> Edited<'_, B> {
    /// Runs `steps` as `origin` and adds to `changed` how many of them changed the document.
    fn run(&mut self, steps: &[Step], origin: Origin, changed: &mut usize) -> Result<(), RpcError> {
        for (command, params) in steps {
            *changed += usize::from(self.kit.execute(&self.id, command, params.clone(), origin)?.changed);
        }
        Ok(())
    }

    /// Runs the steps as `origin` and answers how many of them changed the document.
    fn edit(&mut self, origin: Origin) -> Result<usize, RpcError> {
        let mut changed = 0;
        self.run(self.steps, origin, &mut changed)?;
        Ok(changed)
    }

    /// [`Edited::edit`] with the other steps, and whether it was with them: the same ones run again
    /// when there are none, or when the kit refuses them now.
    fn edit_other(&mut self, origin: Origin) -> Result<(usize, bool), RpcError> {
        let mut changed = 0;
        if let Some(other) = self.other
            && self.run(other, origin, &mut changed).is_ok()
        {
            return Ok((changed, true));
        }
        self.run(self.steps, origin, &mut changed)?;
        Ok((changed, false))
    }

    /// The steps as one call of the agent.
    fn call(&mut self) -> Result<usize, String> {
        self.edit(Origin::Agent).map_err(|e| refused_again(&e))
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
    fn content(&mut self) -> Result<Map<String, Value>, String> {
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

/// `steps` with one text or one number in their parameters another, each such edit in turn: a kit
/// refuses those that name something else than what is there, and takes the others.
fn others(steps: &[Step]) -> Vec<Vec<Step>> {
    let text = |leaf: &Value| leaf.as_str().map(|text| Value::from(format!("{text} 2"))).into_iter().collect::<Vec<_>>();
    let number = |leaf: &Value| match (leaf.as_i64(), leaf.as_f64()) {
        (Some(number), _) => vec![Value::from(number.saturating_add(1)), Value::from(number.saturating_mul(2))],
        (None, Some(number)) => vec![Value::from(number + 1.0), Value::from(number * 2.0)],
        (None, None) => Vec::new(),
    };
    // Another text first: another number may put the second edit where the first one is.
    let leaves: [&Others; 2] = [&text, &number];
    let mut all = Vec::new();
    for leaf in leaves {
        for (nth, (command, params)) in steps.iter().enumerate() {
            for other in varied(&Value::Object(params.clone()), leaf) {
                let Value::Object(params) = other else { continue };
                let mut steps = steps.to_vec();
                steps[nth] = (command.clone(), params);
                all.push(steps);
            }
        }
    }
    all
}

/// What stands in the place of one leaf of the parameters, each in turn.
type Others = dyn Fn(&Value) -> Vec<Value>;

/// `value` with one leaf replaced by each of what `leaf` answers for it, every leaf in turn.
fn varied(value: &Value, leaf: &Others) -> Vec<Value> {
    let mut all = Vec::new();
    match value {
        Value::Array(items) => {
            for (at, item) in items.iter().enumerate() {
                for other in varied(item, leaf) {
                    let mut items = items.clone();
                    items[at] = other;
                    all.push(Value::Array(items));
                }
            }
        }
        Value::Object(members) => {
            for (name, member) in members {
                for other in varied(member, leaf) {
                    let mut members = members.clone();
                    members.insert(name.clone(), other);
                    all.push(Value::Object(members));
                }
            }
        }
        value => all = leaf(value),
    }
    all
}

/// How many edits are tried to find one that can be told from the one of `edit.json`.
const TRIES: usize = 32;

pub(super) fn undo<B: KitBackend>(package: &Package, kit: &mut B, workspace: &Workspace) -> Result<(), Vec<String>> {
    let basic = package.basic()?;
    let file = workspace.root.join(basic);
    let bytes = read(&file)?;
    // What the file holds, and what it holds after `steps`; `None` when they are refused.
    let mut after = |steps: &[Step]| -> Result<_, Vec<String>> {
        let id = open(kit, workspace, basic)?;
        let was = state(kit, &id)?;
        let ran = Edited { kit: &mut *kit, id: id.clone(), steps, other: None }.edit(Origin::Agent).is_ok();
        let now = state(kit, &id)?;
        let _ = kit.close(&id, true);
        Ok((was, ran.then_some(now)))
    };
    // `act` tells of an edit that is missing, is refused or leaves the document as it was.
    let (was, edited) = after(&package.edit)?;
    let Some(edited) = edited.filter(|edited| *edited != was) else { return Ok(()) };
    let mut other = None;
    for steps in others(&package.edit).into_iter().take(TRIES) {
        if after(&steps)?.1.is_some_and(|now| now != was && now != edited) {
            other = Some(steps);
            break;
        }
    }
    // The host gave this handle to read only: a save to it is refused after the kit made the bytes.
    let read_only = workspace.folder.read_only(basic).map_err(|e| vec![format!("cannot grant {basic}: {}", e.message)])?;
    let mut failures = Vec::new();
    // Each check has a fresh document of the file as the package has it.
    let mut on_basic = |check: &dyn Fn(&mut Edited<'_, B>) -> Result<(), String>| -> Result<bool, Vec<String>> {
        std::fs::write(&file, &bytes).map_err(|e| vec![format!("cannot write {basic}: {e}")])?;
        let id = open(kit, workspace, basic)?;
        let mut document = Edited { kit: &mut *kit, id, steps: &package.edit, other: other.as_deref() };
        let failure = check(&mut document).err();
        let id = document.id;
        let _ = kit.close(&id, true);
        let passed = failure.is_none();
        failures.extend(failure);
        Ok(passed)
    };
    // The second measures by what was saved, which the first checks.
    if on_basic(&|document| back_to_the_save(document, &read_only))? {
        on_basic(&call_by_call::<B>)?;
    }
    if on_basic(&hosts_change_alone::<B>)? {
        on_basic(&hosts_change_after_the_persons::<B>)?;
    }
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// Save, change, undo: nothing is unsaved. Change again, or undo past the save: something is.
fn back_to_the_save<B: KitBackend>(document: &mut Edited<'_, B>, read_only: &str) -> Result<(), String> {
    document.save()?;
    let changed = document.call()?;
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
    let changed = document.call()?;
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
fn call_by_call<B: KitBackend>(document: &mut Edited<'_, B>) -> Result<(), String> {
    document.save()?;
    let original = document.content()?;
    let first = document.call()?;
    document.save()?;
    let saved = document.content()?;
    let (second, _) = document.edit_other(Origin::Agent).map_err(|e| refused_again(&e))?;
    // Steps that write what is there already make no second change to take back.
    if document.content()? == saved {
        return Ok(());
    }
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

/// Runs the other steps as a host's (origin `system`), which moves nothing of what the person is
/// offered. Answers whether they were others than `edit.json`'s; `None` when there is nothing to check.
fn hosts_change<B: KitBackend>(document: &mut Edited<'_, B>) -> Result<Option<bool>, String> {
    let (offered, was) = (document.offered()?, document.content()?);
    let told_apart = match document.edit_other(Origin::System) {
        Ok((_, told_apart)) => told_apart,
        // A kit that cannot keep a host's change out of its undo steps refuses it.
        Err(e) if e.code == ErrorReason::CommandDisabled.code() => return Ok(None),
        Err(e) => return Err(format!("a host's change (origin `system`) is refused: {}", detail(&e))),
    };
    if document.content()? == was {
        return Ok(None);
    }
    let now = document.offered()?;
    if now != offered {
        return Err(format!(
            "a host's change (origin `system`) is no undo step of the person (M12a), but it moved what they are offered: \
             canUndo was {} and is {}, canRedo was {} and is {}",
            offered.0, now.0, offered.1, now.1
        ));
    }
    Ok(Some(told_apart))
}

/// A host's change in a document nobody else changed: there is nothing to undo.
fn hosts_change_alone<B: KitBackend>(document: &mut Edited<'_, B>) -> Result<(), String> {
    if hosts_change(document)?.is_none() {
        return Ok(());
    }
    document.nothing_to_undo(
        Origin::User,
        "the person's `edit.undo` took back a host's change (origin `system`), which is no undo step of theirs (M12a)",
    )?;
    document.nothing_to_undo(
        Origin::Agent,
        "the agent's `edit.undo` took back a host's change (origin `system`), which is no undo step of the agent's (M12a)",
    )
}

/// A host's change after steps of the person, the last of them undone so that there is something to undo
/// and to redo: it stays while the person takes their own steps back and puts them there again.
fn hosts_change_after_the_persons<B: KitBackend>(document: &mut Edited<'_, B>) -> Result<(), String> {
    let original = document.content()?;
    // A person's commands may take another form than an agent's; then there is nothing to begin with.
    let Ok(own) = document.edit(Origin::User) else { return Ok(()) };
    let Ok(more) = document.edit(Origin::User) else { return Ok(()) };
    document.undo(Origin::User, more);
    let persons = document.content()?;
    let Some(told_apart) = hosts_change(document)? else { return Ok(()) };
    let both = document.content()?;

    let undone = document.undo(Origin::User, own);
    let left = document.content()?;
    if left == original {
        return Err(
            "the person's `edit.undo` took a host's change (origin `system`) back with their own step: a later change of another stays (M12)"
                .to_owned(),
        );
    }
    if told_apart && left == persons {
        return Err("the person's `edit.undo` took back a host's change (origin `system`) in place of their own step (M12a)".to_owned());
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

#[cfg(test)]
mod tests;
