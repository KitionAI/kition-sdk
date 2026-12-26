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
//!   redo is as it was before it, their Undo takes back their own last step, and nobody's undo takes
//!   the host's change back.

use kition_kit_server::protocol::Origin;
use kition_kit_server::{ErrorReason, KitBackend, RpcError};
use serde_json::{Map, Value};

use super::{Package, Workspace, detail, open, read, state};

/// An open document and the steps of `edit.json`.
struct Edited<'a, B: KitBackend> {
    kit: &'a mut B,
    id: String,
    steps: &'a [(String, Map<String, Value>)],
}

impl<B: KitBackend> Edited<'_, B> {
    /// Runs the steps as `origin` and answers how many of them changed the document.
    fn edit(&mut self, origin: Origin) -> Result<usize, RpcError> {
        let mut changed = 0;
        for (command, params) in self.steps {
            changed += usize::from(self.kit.execute(&self.id, command, params.clone(), origin)?.changed);
        }
        Ok(changed)
    }

    /// The steps as one call of the agent.
    fn call(&mut self) -> Result<usize, String> {
        self.edit(Origin::Agent).map_err(|e| format!("edit.json ran once and is refused when it runs again: {}", detail(&e)))
    }

    /// Runs `edit.undo` as `origin`, `steps` times or until it takes nothing back, and answers how often it did.
    fn undo(&mut self, origin: Origin, steps: usize) -> usize {
        (0..steps).take_while(|_| self.kit.execute(&self.id, "edit.undo", Map::new(), origin).is_ok_and(|undone| undone.changed)).count()
    }

    fn save(&mut self) -> Result<(), String> {
        self.kit.save(&self.id, None, None).map_err(|e| format!("save failed: {}", detail(&e)))?;
        self.unsaved(false, "a document that was just saved has unsaved changes")
    }

    /// Runs `edit.undo` as `origin` at most `most` times and answers how often the document changed.
    fn taken_back(&mut self, origin: Origin, most: usize) -> Result<usize, String> {
        let mut was = self.content()?;
        for taken in 0..most {
            self.undo(origin, 1);
            let now = self.content()?;
            if now == was {
                return Ok(taken);
            }
            was = now;
        }
        Ok(most)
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

pub(super) fn undo<B: KitBackend>(package: &Package, kit: &mut B, workspace: &Workspace) -> Result<(), Vec<String>> {
    let basic = package.basic()?;
    let file = workspace.root.join(basic);
    let bytes = read(&file)?;
    // `act` tells of an edit that is missing, is refused or leaves the document as it was.
    let id = open(kit, workspace, basic)?;
    let was = state(kit, &id)?;
    let ran = Edited { kit: &mut *kit, id: id.clone(), steps: &package.edit }.edit(Origin::Agent).is_ok();
    let edited = ran && state(kit, &id)? != was;
    let _ = kit.close(&id, true);
    if !edited {
        return Ok(());
    }
    // The host gave this handle to read only: a save to it is refused after the kit made the bytes.
    let read_only = workspace.folder.read_only(basic).map_err(|e| vec![format!("cannot grant {basic}: {}", e.message)])?;
    let mut failures = Vec::new();
    // Each check has a fresh document of the file as the package has it.
    let mut on_basic = |check: &dyn Fn(&mut Edited<'_, B>) -> Result<(), String>| -> Result<bool, Vec<String>> {
        std::fs::write(&file, &bytes).map_err(|e| vec![format!("cannot write {basic}: {e}")])?;
        let id = open(kit, workspace, basic)?;
        let mut document = Edited { kit: &mut *kit, id, steps: &package.edit };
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
    if on_basic(&|document| hosts_change(document, false))? {
        on_basic(&|document| hosts_change(document, true))?;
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

/// Two calls, the second taken back as the tools take back a failed one: the first stays, and is what
/// the agent's next `edit.undo` takes back.
fn call_by_call<B: KitBackend>(document: &mut Edited<'_, B>) -> Result<(), String> {
    document.save()?;
    let first = document.call()?;
    let after_first = document.content()?;
    let second = document.call()?;
    // Steps that write what is there already make no second change to take back.
    if document.content()? == after_first {
        return Ok(());
    }
    document.undo(Origin::Agent, second);
    document.unsaved(true, "undoing the agent's last call took back the call before it too: each command is an undo step of its own")?;
    document.undo(Origin::Agent, first);
    document.unsaved(false, "after the agent's last call was undone, `edit.undo` did not take back the call before it (A53)")
}

/// The steps as a host's (origin `system`): on a document nobody changed, or after steps of the person,
/// the last of them undone so that there is something to undo and to redo.
fn hosts_change<B: KitBackend>(document: &mut Edited<'_, B>, after_the_persons: bool) -> Result<(), String> {
    let mut own = 0;
    if after_the_persons {
        // A person's commands may take another form than an agent's; then there is nothing to begin with.
        let Ok(kept) = document.edit(Origin::User) else { return Ok(()) };
        let Ok(more) = document.edit(Origin::User) else { return Ok(()) };
        document.undo(Origin::User, more);
        own = kept;
    }
    let (offered, was) = (document.offered()?, document.content()?);
    match document.edit(Origin::System) {
        Ok(_) => {}
        // A kit that cannot keep a host's change out of its undo steps refuses it.
        Err(e) if e.code == ErrorReason::CommandDisabled.code() => return Ok(()),
        Err(e) => return Err(format!("a host's change (origin `system`) is refused: {}", detail(&e))),
    }
    let changed = document.content()?;
    if changed == was {
        return Ok(());
    }
    let now = document.offered()?;
    if now != offered {
        return Err(format!(
            "a host's change (origin `system`) is no undo step of the person (M12a), but it moved what they are offered: \
             canUndo was {} and is {}, canRedo was {} and is {}",
            offered.0, now.0, offered.1, now.1
        ));
    }
    if document.taken_back(Origin::User, own + 1)? > own {
        return Err("the person's `edit.undo` took back a host's change (origin `system`), which is no undo step of theirs (M12a)".to_owned());
    }
    if own == 0 && document.taken_back(Origin::Agent, 1)? > 0 {
        return Err("the agent's `edit.undo` took back a host's change (origin `system`), which is no undo step of the agent's (M12a)".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
