use std::cell::{Cell, RefCell};

use kition_kit::kdm::{Origin, OriginKind, UndoScope};
use kition_kit::{KitCommand, KitDocument};
use serde_json::{Value, json};

use super::super::{Package, Workspace};
use crate::test_support::lent_turn;
use crate::{Headless, KitInfo};
use kition_kit_server::KitBackend;

/// What the kit below does wrong.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Fault {
    None,
    /// An undo is one more change since the save.
    CountsAnUndo,
    /// `save` takes what it wrote for saved, before the host wrote the file.
    SavedBeforeWritten,
    /// Any undo leaves the document clean.
    CleanAfterAnUndo,
    /// The document stays clean after an undo to the save, whatever changes next.
    CleanFromThenOn,
    /// A save drops the undo steps.
    ForgetsAtASave,
    /// A change joins the undo step before it.
    JoinsSteps,
    /// A host's change is a step of the person's.
    HostIsThePerson,
    /// A host's change is a step of the agent's.
    HostIsTheAgent,
    /// A host's change drops what the person can redo.
    HostDropsTheRedo,
    /// The undo steps are gone once an undo is back at the save.
    ForgetsBackAtTheSave,
    /// An undo leaves the document as it was before the step, without what others did since.
    UndoesToASnapshot,
    /// A redo leaves the document as it was after the step, without what others did since.
    RedoesToASnapshot,
    /// An undo takes back the last lines there are, whoever added them.
    UndoesTheLast,
    /// The person's undo does nothing once a host changed the document.
    UndoesNothingAfterAHost,
    /// The person's undo empties their lines and leaves them there once a host changed the document.
    LeavesEmptyLinesAfterAHost,
}

thread_local! {
    static FAULT: Cell<Fault> = const { Cell::new(Fault::None) };
}

fn fault(is: Fault) -> bool {
    FAULT.get() == is
}

type Line = (u64, String);

/// The lines a step added, and all there were before and after it.
#[derive(Clone)]
struct Step {
    lines: Vec<Line>,
    before: Vec<Line>,
    after: Vec<Line>,
}

/// A text file that grows a line at a time. An undo takes back the lines of its own author's last
/// step and leaves the others'.
struct LinesDocument {
    lines: Vec<Line>,
    next: u64,
    revision: u64,
    /// The lines the file holds, and the revision that had them.
    saved: RefCell<(Vec<String>, u64)>,
    /// The person's undo and redo steps, then the agent's.
    steps: RefCell<[[Vec<Step>; 2]; 2]>,
    undone: bool,
    /// A host changed the document.
    hosted: bool,
}

impl LinesDocument {
    fn texts(&self) -> Vec<String> {
        self.lines.iter().map(|(_, text)| text.clone()).collect()
    }

    fn run(&mut self, command: &str, params: &Value, origin: &Origin) -> Result<Value, String> {
        let scope = UndoScope::of(origin.kind).or_else(|| match FAULT.get() {
            Fault::HostIsThePerson => Some(UndoScope::Person),
            Fault::HostIsTheAgent => Some(UndoScope::Agent),
            _ => None,
        });
        match command {
            // Refuses a file that got too long, and changes nothing.
            "line.limit" => {
                let most = params["most"].as_u64().ok_or("`most` is missing")?;
                return if self.lines.len() as u64 > most { Err(format!("there are more than {most} lines")) } else { Ok(json!({})) };
            }
            "line.call" if origin.kind != OriginKind::Agent => return Err("only an agent calls a line".into()),
            "line.add" | "line.put" | "line.number" | "line.mark" | "line.call" => {
                let text = if command == "line.mark" { "marked" } else { params["text"].as_str().ok_or("`text` is missing")? };
                // `line.number` puts the number of lines there were after the text.
                let text = if command == "line.number" { format!("{text} {}", self.lines.len()) } else { text.to_owned() };
                let line = (self.next, text);
                // `line.put` and `line.mark` add no line that is there.
                if ["line.put", "line.mark"].contains(&command) && self.lines.iter().any(|(_, text)| *text == line.1) {
                    return Ok(json!({}));
                }
                self.hosted |= origin.kind == OriginKind::System;
                self.next += 1;
                let before = self.lines.clone();
                self.lines.push(line.clone());
                if let Some(scope) = scope {
                    let [undo, redo] = &mut self.steps.get_mut()[usize::from(scope == UndoScope::Agent)];
                    redo.clear();
                    match undo.last_mut() {
                        Some(last) if fault(Fault::JoinsSteps) => last.lines.push(line),
                        _ => undo.push(Step { lines: vec![line], before, after: self.lines.clone() }),
                    }
                } else if fault(Fault::HostDropsTheRedo) {
                    self.steps.get_mut()[0][1].clear();
                }
                self.undone &= fault(Fault::CleanFromThenOn);
            }
            "edit.undo" | "edit.redo" => {
                let after_a_host = self.hosted && scope == Some(UndoScope::Person);
                if after_a_host && fault(Fault::UndoesNothingAfterAHost) {
                    return Ok(json!({}));
                }
                let [undo, redo] = &mut self.steps.get_mut()[usize::from(scope == Some(UndoScope::Agent))];
                let (from, to) = if command == "edit.undo" { (undo, redo) } else { (redo, undo) };
                let step = from.pop().ok_or("there is no step to take back")?;
                match (command, FAULT.get()) {
                    ("edit.undo", Fault::UndoesToASnapshot) => self.lines.clone_from(&step.before),
                    ("edit.undo", Fault::UndoesTheLast) => self.lines.truncate(self.lines.len() - step.lines.len()),
                    ("edit.undo", Fault::LeavesEmptyLinesAfterAHost) if after_a_host => {
                        self.lines.iter_mut().filter(|line| step.lines.contains(line)).for_each(|(_, text)| text.clear());
                    }
                    ("edit.undo", _) => self.lines.retain(|line| !step.lines.contains(line)),
                    (_, Fault::RedoesToASnapshot) => self.lines.clone_from(&step.after),
                    _ => {
                        self.lines.extend(step.lines.iter().cloned());
                        self.lines.sort();
                    }
                }
                to.push(step);
                self.undone = true;
                if fault(Fault::ForgetsBackAtTheSave) && self.texts() == self.saved.borrow().0 {
                    *self.steps.get_mut() = Default::default();
                }
            }
            _ => return Err(format!("unknown command `{command}`")),
        }
        self.revision += 1;
        Ok(json!({}))
    }
}

impl KitDocument for LinesDocument {
    fn open(_name: &str, bytes: &[u8]) -> Result<Self, String> {
        let texts: Vec<String> = std::str::from_utf8(bytes).map_err(|error| error.to_string())?.lines().map(str::to_owned).collect();
        Ok(Self {
            next: texts.len() as u64,
            lines: (0..).zip(texts.iter().cloned()).collect(),
            revision: 0,
            saved: RefCell::new((texts, 0)),
            steps: RefCell::default(),
            undone: false,
            hosted: false,
        })
    }
    fn create(name: &str, _width: u32, _height: u32) -> Result<Self, String> {
        Self::open(name, b"")
    }
    fn width(&self) -> u32 {
        1
    }
    fn height(&self) -> u32 {
        1
    }
    fn revision(&self) -> u64 {
        self.revision
    }
    fn dirty(&self) -> bool {
        let saved = self.saved.borrow();
        if fault(Fault::CountsAnUndo) {
            return self.revision != saved.1;
        }
        let clean = self.undone && (fault(Fault::CleanAfterAnUndo) || fault(Fault::CleanFromThenOn));
        !clean && self.texts() != saved.0
    }
    fn render(&self, _x: f64, _y: f64, _scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn render_area(&self, _x0: i32, _y0: i32, _x1: i32, _y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        Ok(vec![0; (width * height * 4) as usize])
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        self.run(command, &params, &Origin::person("person:local"))
    }
    fn inspect(&self) -> Result<Value, String> {
        let [undo, redo] = &self.steps.borrow()[0];
        Ok(json!({ "canUndo": !undo.is_empty(), "canRedo": !redo.is_empty(), "lines": self.texts() }))
    }
    fn commands(&self) -> Vec<KitCommand> {
        let command = |id: &str, schema: Value| KitCommand {
            id: id.into(),
            title: id.into(),
            schema: Some(schema),
            mutates: true,
            enabled: true,
            ..KitCommand::default()
        };
        vec![
            command("line.add", json!({ "text": { "type": "string", "required": true } })),
            command("line.put", json!({ "text": { "type": "string", "required": true } })),
            command("line.number", json!({ "text": { "type": "string", "required": true } })),
            command("line.mark", json!({ "on": { "type": "boolean", "required": true } })),
            command("line.call", json!({ "text": { "type": "string", "required": true } })),
            command("line.limit", json!({ "most": { "type": "integer", "required": true } })),
            command("edit.undo", json!({})),
            command("edit.redo", json!({})),
        ]
    }
    fn save(&self, _name: Option<&str>) -> Result<Vec<u8>, String> {
        if fault(Fault::SavedBeforeWritten) {
            *self.saved.borrow_mut() = (self.texts(), self.revision);
        }
        if fault(Fault::ForgetsAtASave) {
            *self.steps.borrow_mut() = Default::default();
        }
        Ok(self.texts().join("\n").into_bytes())
    }
    fn mark_saved(&mut self) {
        self.saved = RefCell::new((self.texts(), self.revision));
        self.undone = false;
    }
}

const MANIFEST: &str = r#"{
  "id": "kit.lines", "version": "0.1.0",
  "formats": [{ "id": "lines", "extensions": ["lines"], "role": "edit" }],
  "agent": { "prefix": "lines" }
}"#;

/// The phase on a file of one line, with `steps` as `edit.json`, for a kit that does `fault` wrong.
fn undo_phase(fault: Fault, steps: &Value) -> Result<(), Vec<String>> {
    undo_phase_with(fault, steps, &Value::Null)
}

/// [`undo_phase`] with the `other` steps of `edit.json`.
fn undo_phase_with(fault: Fault, steps: &Value, other: &Value) -> Result<(), Vec<String>> {
    undo_phase_of(fault, &json!({ "steps": steps, "other": other }))
}

/// [`undo_phase`] with all of `edit.json`.
fn undo_phase_of(fault: Fault, edit: &Value) -> Result<(), Vec<String>> {
    let _turn = lent_turn();
    FAULT.set(fault);
    let repo = std::env::temp_dir().join(format!("kition-undo-phase-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&repo);
    std::fs::create_dir_all(repo.join("conformance")).unwrap();
    std::fs::write(repo.join("conformance/basic.lines"), "one").unwrap();
    std::fs::write(repo.join("conformance/edit.json"), edit.to_string()).unwrap();
    let (package, _) = Package::read(&serde_json::from_str(MANIFEST).unwrap(), &repo);
    let workspace = Workspace::new(&repo, "undo").unwrap();
    let mut kit = Headless::<LinesDocument>::new(KitInfo::from_manifest(MANIFEST, &[], &[]).unwrap());
    kit.run_as = Some(|document, command, params, origin| document.run(command, &params, origin));
    kit.set_host(workspace.folder.host());
    let outcome = super::undo(&package, &mut kit, &workspace);
    let _ = std::fs::remove_dir_all(repo);
    outcome
}

fn two_lines() -> Value {
    json!([{ "command": "line.add", "params": { "text": "two" } }, { "command": "line.add", "params": { "text": "three" } }])
}

/// An edit that changes nothing when it runs again.
fn one_line() -> Value {
    json!([{ "command": "line.put", "params": { "text": "two" } }])
}

// regressions/issue-failed-run-loses-agent-undo
#[test]
fn a_kit_that_compares_with_what_it_saved_passes() {
    assert_eq!(undo_phase(Fault::None, &two_lines()), Ok(()));
    assert_eq!(undo_phase(Fault::None, &one_line()), Ok(()));
}

// regressions/issue-failed-run-loses-agent-undo
#[test]
fn an_undo_that_leaves_the_saved_document_unsaved_is_told() {
    for (fault, told) in [
        (Fault::CountsAnUndo, "took back every change since the save, and the document still has unsaved changes"),
        (Fault::SavedBeforeWritten, "a save that was refused left no unsaved changes"),
        (Fault::CleanAfterAnUndo, "took back a change the file holds, and the document has no unsaved changes"),
        (Fault::CleanFromThenOn, "a change after an undo back to the save left no unsaved changes"),
        (Fault::ForgetsAtASave, "takes back nothing"),
        (Fault::JoinsSteps, "undoing the agent's last call took back the call before it too"),
        (Fault::ForgetsBackAtTheSave, "undone back to the save, `edit.undo` did not take back the call before it"),
    ] {
        let failures = undo_phase(fault, &two_lines()).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
}

// regressions/issue-host-change-in-person-undo
#[test]
fn a_hosts_change_that_is_an_undo_step_is_told() {
    for (fault, told) in [
        (Fault::HostIsThePerson, "canUndo was false and is true"),
        (Fault::HostIsTheAgent, "the agent's `edit.undo` took back a host's change"),
        (Fault::HostDropsTheRedo, "canRedo was true and is false"),
        (Fault::UndoesToASnapshot, "took a host's change (origin `system`) back with their own step"),
        (Fault::UndoesTheLast, "took back a host's change (origin `system`) in place of their own step"),
        (Fault::RedoesToASnapshot, "`edit.redo` did not put back what their `edit.undo` took"),
        (Fault::UndoesNothingAfterAHost, "took back nothing of their own step after a host's change"),
        (Fault::LeavesEmptyLinesAfterAHost, "did not leave what the host's change alone leaves"),
    ] {
        let failures = undo_phase(fault, &two_lines()).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
}

/// An edit that changes nothing when it runs again hides none of this: the second one has another text.
// regressions/issue-failed-run-loses-agent-undo
#[test]
fn an_edit_that_can_run_once_is_followed_by_another() {
    for (fault, told) in [
        (Fault::JoinsSteps, "undoing the agent's last call took back the call before it too"),
        (Fault::ForgetsBackAtTheSave, "undone back to the save, `edit.undo` did not take back the call before it"),
        (Fault::UndoesToASnapshot, "took a host's change (origin `system`) back with their own step"),
        (Fault::UndoesTheLast, "took back a host's change (origin `system`) in place of their own step"),
    ] {
        let failures = undo_phase(fault, &one_line()).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
}

/// A new object may take its name or number from what is there: the host's line is `a 2 2` beside the
/// person's and `a 2 1` without it. That is no fault, and hides none.
// regressions/issue-host-change-in-person-undo
#[test]
fn a_hosts_change_that_is_numbered_by_what_is_there_is_its_own_still() {
    let steps = json!([{ "command": "line.number", "params": { "text": "a" } }]);
    assert_eq!(undo_phase(Fault::None, &steps), Ok(()));
    for (fault, told) in [
        (Fault::UndoesTheLast, "took back a host's change (origin `system`) in place of their own step"),
        (Fault::UndoesNothingAfterAHost, "took back nothing of their own step after a host's change"),
        (Fault::LeavesEmptyLinesAfterAHost, "did not leave what the host's change alone leaves"),
    ] {
        let failures = undo_phase(fault, &steps).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
}

/// An edit with no text and no number that changes nothing when it runs again gives no second one. The
/// check passed then and had looked at nothing.
// regressions/issue-failed-run-loses-agent-undo
#[test]
fn a_check_without_a_second_edit_does_not_pass() {
    let steps = json!([{ "command": "line.mark", "params": { "on": true } }]);
    let failures = undo_phase(Fault::None, &steps).unwrap_err();
    assert_eq!(failures.len(), 2, "{failures:#?}");
    for (failure, unknown) in failures.iter().zip(["one call of the agent at a time", "takes back theirs and leaves the host's"]) {
        assert!(failure.starts_with("not exercised: ") && failure.contains(unknown) && failure.contains("an `other`"), "{failure}");
    }

    // The package says what the second edit is.
    assert_eq!(undo_phase_with(Fault::None, &steps, &one_line()), Ok(()));
    for (fault, told) in [
        (Fault::JoinsSteps, "undoing the agent's last call took back the call before it too"),
        (Fault::UndoesNothingAfterAHost, "took back nothing of their own step after a host's change"),
    ] {
        let failures = undo_phase_with(fault, &steps, &one_line()).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
    // One that does what `edit.json` does is none.
    let failures = undo_phase_with(Fault::None, &steps, &steps).unwrap_err();
    assert!(failures.len() == 2 && failures.iter().all(|failure| failure.starts_with("not exercised: ")), "{failures:#?}");
}

/// An agent may write otherwise than a person and a host do. What those two write is in `editor`, and what
/// the agent writes is checked with its own steps still.
// regressions/issue-host-change-in-person-undo
#[test]
fn a_person_and_a_host_who_write_otherwise_than_an_agent_have_steps_of_their_own() {
    let call = |text: &str| json!([{ "command": "line.call", "params": { "text": text } }]);
    let failures = undo_phase(Fault::None, &call("two")).unwrap_err();
    assert!(failures.len() == 1 && failures[0].contains("a host's change (origin `system`) is refused"), "{failures:#?}");

    let edit = |other: Value| json!({ "steps": call("two"), "editor": { "steps": two_lines(), "other": other } });
    assert_eq!(undo_phase_of(Fault::None, &edit(Value::Null)), Ok(()));
    // What the package names is what the host writes: one that does what `steps` does is none.
    let failures = undo_phase_of(Fault::None, &edit(two_lines())).unwrap_err();
    assert!(
        failures.len() == 1 && failures[0].starts_with("not exercised: no host's change") && failures[0].contains("an `editor`"),
        "{failures:#?}"
    );
    for (fault, told) in [
        (Fault::JoinsSteps, "undoing the agent's last call took back the call before it too"),
        (Fault::ForgetsBackAtTheSave, "undone back to the save, `edit.undo` did not take back the call before it"),
        (Fault::HostIsThePerson, "canUndo was false and is true"),
        (Fault::UndoesToASnapshot, "took a host's change (origin `system`) back with their own step"),
        (Fault::UndoesTheLast, "took back a host's change (origin `system`) in place of their own step"),
        (Fault::LeavesEmptyLinesAfterAHost, "did not leave what the host's change alone leaves"),
    ] {
        let failures = undo_phase_of(fault, &edit(Value::Null)).unwrap_err();
        assert!(failures.len() == 1 && failures[0].contains(told), "{fault:?}: {failures:#?}");
    }
}

/// A second edit that runs on the file and is refused after the first one leaves half of itself behind:
/// that document is dropped, and another edit tried where the check needs it.
// regressions/issue-failed-run-loses-agent-undo
#[test]
fn an_edit_that_is_refused_after_the_first_one_is_not_the_second() {
    // With another text there are three lines after the second edit, and two are the most.
    let steps = json!([{ "command": "line.add", "params": { "text": "two" } }, { "command": "line.limit", "params": { "most": 2 } }]);
    let failures = undo_phase(Fault::JoinsSteps, &steps).unwrap_err();
    assert!(failures.len() == 1 && failures[0].contains("took back the call before it too"), "{failures:#?}");
    // A host's line with the same text is not told from the person's.
    let failures = undo_phase(Fault::None, &steps).unwrap_err();
    assert!(failures.len() == 1 && failures[0].starts_with("not exercised: no host's change"), "{failures:#?}");
    assert_eq!(undo_phase_with(Fault::None, &steps, &json!([{ "command": "line.add", "params": { "text": "three" } }])), Ok(()));
}

thread_local! {
    static ASKED: Cell<usize> = const { Cell::new(0) };
}

/// Every other edit is a copy of the whole one: a list of numbers made as many copies of itself as it has
/// numbers, and all but the first few were dropped.
// regressions/issue-failed-run-loses-agent-undo
#[test]
fn another_edit_is_made_when_it_is_tried() {
    let numbers = Value::from(vec![1; 1000]);
    let one = |leaf: &Value| {
        ASKED.set(ASKED.get() + 1);
        vec![leaf.clone()]
    };
    assert_eq!(super::varied(&numbers, one).take(super::TRIES).count(), super::TRIES);
    assert_eq!(ASKED.get(), super::TRIES);
}

#[test]
fn another_edit_has_one_text_or_number_that_is_not_the_first_ones() {
    let Value::Object(params) = json!({ "at": [{ "x": 1.5 }, "a"], "on": true, "size": 4 }) else { panic!("an object") };
    let steps = [("shape.add".to_owned(), params)];
    let params: Vec<Value> = super::others(&steps).map(|steps| Value::Object(steps[0].1.clone())).collect();
    assert_eq!(
        params,
        [
            json!({ "at": [{ "x": 1.5 }, "a 2"], "on": true, "size": 4 }),
            json!({ "at": [{ "x": 2.5 }, "a"], "on": true, "size": 4 }),
            json!({ "at": [{ "x": 3.0 }, "a"], "on": true, "size": 4 }),
            json!({ "at": [{ "x": 1.5 }, "a"], "on": true, "size": 5 }),
            json!({ "at": [{ "x": 1.5 }, "a"], "on": true, "size": 8 }),
        ]
    );
}

/// An edit that is missing, is refused or changes nothing is what `act` tells of.
#[test]
fn an_edit_that_changes_nothing_is_left_to_the_act_phase() {
    for steps in [json!([]), json!([{ "command": "line.add" }]), json!([{ "command": "line.remove" }])] {
        assert_eq!(undo_phase(Fault::CountsAnUndo, &steps), Ok(()), "{steps}");
    }
}
