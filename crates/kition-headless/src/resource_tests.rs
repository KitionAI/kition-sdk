//! Engine contract E9c with a lock: the files a kit brings are read from the machine's folder by their
//! content, and asked of the host when they are not there. What would stay wrong without one waits for
//! it, or is refused with the document as it was; the engine is never told that a file does not exist.

use std::sync::{Mutex, MutexGuard};

use grid_kit::GridDocument;
use kition_kit::fonts::FontUse;
use kition_kit_server::HostCall;
use kition_resources::{Folder, LockedFile, sha256_of};

use super::*;
use crate::font_tests::scratch;

const SONG: &str = "fonts/song/Song.ttf";
const BYTES: &[u8] = b"song";
/// What a "sung" grid is heard with; nothing that is drawn needs it.
const TUNE: &str = "instruments/tune/tune.opus";
const NOTES: &[u8] = b"notes";
/// The grey a cell is set to by a command that writes in Chinese and measures it.
const INK: u64 = 5;

/// Whether the engine has the font, and how often it was drawn or written out without it.
static ENGINE: Mutex<(bool, usize)> = Mutex::new((false, 0));
/// Whether it has the tune.
static HEARD: Mutex<bool> = Mutex::new(false);
static TURN: Mutex<()> = Mutex::new(());

fn heard() -> MutexGuard<'static, bool> {
    HEARD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn engine() -> MutexGuard<'static, (bool, usize)> {
    ENGINE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The grid kit, whose text needs `SONG` once a command wrote some, and whose sound needs `TUNE` when
/// its name says that it is sung.
struct Lettered(GridDocument, Mutex<bool>, bool);

impl Lettered {
    fn draw(&self) {
        let mut engine = engine();
        engine.1 += usize::from(!engine.0 && *self.1.lock().unwrap());
    }
}

impl KitDocument for Lettered {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        GridDocument::open(name, bytes).map(|grid| Self(grid, Mutex::new(name.contains("chinese")), name.contains("sung")))
    }
    fn create(name: &str, width: u32, height: u32) -> Result<Self, String> {
        GridDocument::create(name, width, height).map(|grid| Self(grid, Mutex::new(false), false))
    }
    fn width(&self) -> u32 {
        self.0.width()
    }
    /// Twice as high while the font its text flows in is not here.
    fn height(&self) -> u32 {
        self.0.height() * if self.package_resources().is_empty() { 1 } else { 2 }
    }
    fn revision(&self) -> u64 {
        self.0.revision()
    }
    fn dirty(&self) -> bool {
        self.0.dirty()
    }
    fn render(&self, x: f64, y: f64, scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.draw();
        self.0.render(x, y, scale, width, height)
    }
    fn render_area(&self, x0: i32, y0: i32, x1: i32, y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.0.render_area(x0, y0, x1, y1, width, height)
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        if command == "grid.exportPgm" && !self.background_resources().is_empty() {
            return Err("unavailable: the tune is not here".into());
        }
        self.0.execute(command, params)
    }
    fn inspect(&self) -> Result<Value, String> {
        self.0.inspect()
    }
    fn commands(&self) -> Vec<KitCommand> {
        self.0.commands()
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        self.0.save(name)
    }
    fn mark_saved(&mut self) {
        self.0.mark_saved();
    }
    fn command_fonts(&self, command: &str, params: &Value) -> Vec<FontUse> {
        let measures = command == "grid.set" && params["grey"] == INK;
        *self.1.lock().unwrap() |= measures;
        if measures { vec![FontUse::family("Song")] } else { Vec::new() }
    }
    fn package_resources(&self) -> Vec<String> {
        if *self.1.lock().unwrap() && !engine().0 { vec![SONG.into()] } else { Vec::new() }
    }
    fn background_resources(&self) -> Vec<String> {
        if self.2 && !*heard() { vec![TUNE.into()] } else { Vec::new() }
    }
    fn check(&self) -> Vec<kition_kit::diagnostics::Diagnostic> {
        self.draw();
        Vec::new()
    }
    fn package_resources_to_open(name: &str, _bytes: &[u8]) -> Vec<String> {
        if name.starts_with("import") && !engine().0 { vec![SONG.into()] } else { Vec::new() }
    }
    fn add_package_resource(path: &str, bytes: Vec<u8>) -> bool {
        assert_eq!(bytes, if path == SONG { BYTES } else { NOTES }, "the engine gets the file itself, never an empty one");
        if path == SONG {
            engine().0 = true
        } else {
            *heard() = true
        }
        true
    }
}

/// A host that keeps the machine's folder, and gets the file into it after `late` questions; `None`: it
/// cannot get it now.
struct Shop {
    files: HostFolder,
    folder: Folder,
    late: Mutex<Option<usize>>,
    asked: Mutex<usize>,
}

impl HostCall for Shop {
    fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        if method != "resources.fetch" {
            return kition_kit_host::HostService::serve(self.files.files(), method, params);
        }
        let path = params["paths"][0].as_str().unwrap();
        assert_eq!(params, json!({"paths": [path]}));
        *self.asked.lock().unwrap() += 1;
        let mut late = self.late.lock().unwrap();
        Ok(match &mut *late {
            None => json!({"files": [{"path": path, "status": "unavailable", "detail": "no connection"}]}),
            Some(0) => {
                let at = self.folder.path(&locked(path));
                std::fs::create_dir_all(at.parent().unwrap()).unwrap();
                std::fs::write(at, if path == SONG { BYTES } else { NOTES }).unwrap();
                json!({"files": [{"path": path, "status": "here"}]})
            }
            Some(left) => {
                *left -= 1;
                json!({"files": [{"path": path, "status": "coming"}]})
            }
        })
    }
}

fn lock() -> kition_resources::Lock {
    let file = |path: &str, bytes: &[u8]| json!({"path": path, "sha256": sha256_of(bytes), "size": bytes.len(), "install": "use"});
    let text = json!({"format": 1, "files": [file(SONG, BYTES), file(TUNE, NOTES)]});
    kition_resources::Lock::parse(&text.to_string()).unwrap()
}

fn locked(path: &str) -> LockedFile {
    lock().file(path).unwrap().clone()
}

/// A kit with a lock, on a host that gets its file after `late` questions, and the document `name` open.
fn opened(test: &str, name: &str, late: Option<usize>) -> (Headless<Lettered>, Arc<Shop>, Result<String, RpcError>) {
    *engine() = (false, 0);
    *heard() = false;
    let root = scratch(test);
    std::fs::create_dir_all(root.join("work")).unwrap();
    std::fs::write(root.join("work").join(name), GridDocument::create("a.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    let files = HostFolder::new(&root.join("work")).unwrap();
    let shop = Arc::new(Shop { files, folder: Folder::new(root.join("resources")), late: Mutex::new(late), asked: Mutex::default() });
    let mut kit = Headless::<Lettered>::new(KitInfo::from_manifest(include_str!("../../../examples/grid-kit/kit.json"), &[], &[]).unwrap());
    kit.resources = Arc::new(PackageFiles::of(Some(lock()), &root.join("package"), Some(root.join("resources"))));
    kit.set_host(Host::new(vec!["storage".into(), "resources".into()], Arc::clone(&shop) as Arc<dyn HostCall>));
    let file = shop.files.file(name).unwrap();
    let id = kit.open(OpenRequest { file: &file, read_only: false, create: None }).map(|info| info.id);
    (kit, shop, id)
}

fn set_grey(kit: &mut Headless<Lettered>, id: &str, grey: u64) -> Result<(), RpcError> {
    let params = Map::from_iter([("x".into(), json!(0)), ("y".into(), json!(0)), ("grey".into(), json!(grey))]);
    kit.execute(id, "grid.set", params, Origin::User).map(|_| ())
}

fn detail(error: &RpcError) -> String {
    serde_json::to_string(error).unwrap()
}

/// The files are in the `resources/` folder beside the executable or in the machine's, by their kind
/// and content: only one the lock lists is read, and only when its bytes are the lock's.
#[test]
fn what_a_kit_brings_is_read_from_the_folder_beside_it() {
    let root = scratch("package-resources");
    let [beside, shared] = [root.join("package/resources"), root.join("resources")];
    let files = PackageFiles::of(Some(lock()), &root.join("package"), Some(shared.clone()));
    assert_eq!(files.read(SONG), None);
    for folder in [&beside, &shared] {
        let at = Folder::new(folder.clone()).path(&locked(SONG));
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(&at, b"gnos").unwrap();
        assert_eq!(files.read(SONG), None, "other bytes than the lock's");
        std::fs::write(&at, BYTES).unwrap();
        assert_eq!(files.read(SONG).as_deref(), Some(BYTES));
        std::fs::remove_file(at).unwrap();
    }
    std::fs::write(root.join("secret"), b"secret").unwrap();
    for path in ["Song.ttf", "fonts/song/Gone.ttf", "../secret", "..", "", "fonts", "fonts/../../secret"] {
        assert_eq!(files.read(path), None, "{path}");
    }
    assert!(!PackageFiles::of(None, &root.join("package"), Some(shared)).any(), "a kit without a lock brings none");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_command_that_measures_text_waits_for_its_file() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-waits", "a.grid", Some(3));
    set_grey(&mut kit, &id.clone().unwrap(), 9).unwrap();
    assert_eq!(*shop.asked.lock().unwrap(), 0, "a document without Chinese asks for no Chinese font");
    set_grey(&mut kit, &id.unwrap(), INK).unwrap();
    assert_eq!((engine().0, *shop.asked.lock().unwrap()), (true, 4));
}

/// A host that does not answer, and how long it was waited for.
struct Silent(Mutex<Vec<std::time::Duration>>);

impl HostCall for Silent {
    fn call(&self, method: &str, _params: Value) -> Result<Value, RpcError> {
        panic!("{method} waits without an end")
    }
    fn call_within(&self, _method: &str, _params: Value, within: std::time::Duration) -> Result<Value, RpcError> {
        self.0.lock().unwrap().push(within);
        Err(RpcError::internal("the host did not answer"))
    }
}

#[test]
fn a_host_that_does_not_answer_is_waited_for_no_longer_than_the_call() {
    let root = scratch("resource-silent");
    let files = PackageFiles::of(Some(lock()), &root.join("package"), None);
    let silent = Arc::new(Silent(Mutex::default()));
    let host = Host::new(vec!["resources".into()], Arc::clone(&silent) as Arc<dyn HostCall>);
    let now = Instant::now();
    for until in [now + READ_WAIT, now] {
        assert!(files.give::<Lettered>(Some(&host), &[SONG.to_owned()], until).is_err());
    }
    let second = std::time::Duration::from_secs(1);
    let waits = silent.0.lock().unwrap();
    assert!(matches!(waits[..], [first, last] if first > second && first <= READ_WAIT && last <= second), "{waits:?}");
}

#[test]
fn it_is_refused_when_the_file_cannot_be_had_and_runs_once_it_can() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-refused", "a.grid", None);
    let id = id.unwrap();
    let before = kit.docs[0].doc.save(None).unwrap();
    let error = detail(&set_grey(&mut kit, &id, INK).unwrap_err());
    assert!(error.contains(SONG) && error.contains("no connection") && error.contains("the document was not changed"), "{error}");
    assert_eq!(kit.docs[0].doc.save(None).unwrap(), before);
    set_grey(&mut kit, &id, 9).unwrap();
    *shop.late.lock().unwrap() = Some(0);
    set_grey(&mut kit, &id, INK).unwrap();
    assert!(engine().0);
}

#[test]
fn an_import_that_measures_text_opens_with_its_file_or_not_at_all() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (_kit, _shop, id) = opened("resource-import", "import.grid", None);
    assert!(detail(&id.unwrap_err()).contains("the file was not opened"));
    let (_kit, _shop, id) = opened("resource-import", "import.grid", Some(1));
    assert!(id.is_ok() && engine().0);
}

#[test]
fn a_document_opens_and_a_preview_is_drawn_with_what_there_is() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-preview", "chinese.grid", None);
    let id = id.unwrap();
    let shot = ScreenshotRequest { scope: kition_kit_server::protocol::ScreenshotScope::Canvas, max_size: 16, scale: 1.0, target: None };
    let drawn = kit.screenshot(&id, &shot).unwrap();
    assert_eq!((*engine(), drawn.width, drawn.height), ((false, 1), 2, 4));
    *shop.late.lock().unwrap() = Some(1);
    let drawn = kit.screenshot(&id, &shot).unwrap();
    assert_eq!((*engine(), drawn.width, drawn.height), ((true, 1), 2, 2), "drawn once, with the file, and in the size it gives");
}

#[test]
fn a_read_keeps_its_wait_for_a_background_file() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-read-limit", "sung.grid", Some(1));
    let index = kit.position(&id.unwrap()).unwrap();
    let read = |doc: &mut Lettered| doc.execute("grid.exportPgm", json!({})).map_err(command_error);
    let error = kit.with_resources(index, Instant::now(), read).unwrap_err();
    assert!(detail(&error).contains("still being downloaded"));
    assert_eq!(*shop.asked.lock().unwrap(), 1);
    kit.with_resources(index, Instant::now() + READ_WAIT, read).unwrap();
    assert!(*heard());
}

#[test]
fn a_read_shares_one_deadline_across_files() {
    let _lent = crate::test_support::lent_turn();
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-deadline", "sung chinese.grid", Some(usize::MAX));
    let index = kit.position(&id.unwrap()).unwrap();
    let until = Instant::now() + std::time::Duration::from_millis(250);
    let read = |doc: &mut Lettered| {
        // The font used up the wait. The tune would arrive on a second request.
        *shop.late.lock().unwrap() = Some(1);
        doc.execute("grid.exportPgm", json!({})).map_err(command_error)
    };
    let error = kit.with_resources(index, until, read).unwrap_err();
    assert!(detail(&error).contains(TUNE) && detail(&error).contains("still being downloaded"));
    assert!(!*heard());
    assert_eq!(*shop.late.lock().unwrap(), Some(0));
}

#[test]
fn a_planned_read_keeps_the_short_wait() {
    let _lent = crate::test_support::lent_turn();
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-plan", "sung.grid", Some(1));
    id.unwrap();
    let mut doc = Lettered::open("sung.grid", &kit.docs[0].doc.save(None).unwrap()).unwrap();
    let started = Instant::now() - READ_WAIT;
    let error = kit.plan_step(&mut doc, "grid.exportPgm", json!({}), started).unwrap_err();
    assert!(detail(&error).contains(TUNE) && detail(&error).contains("still being downloaded"));
    assert_eq!(*shop.asked.lock().unwrap(), 1);
    *shop.late.lock().unwrap() = Some(1);
    kit.plan_step(&mut doc, "grid.set", json!({"x": 0, "y": 0, "grey": INK}), started).unwrap();
    assert!(engine().0);
}

#[test]
fn a_command_that_needs_a_background_file_runs_again_with_it() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-background", "sung.grid", Some(2));
    let id = id.unwrap();
    set_grey(&mut kit, &id, 9).unwrap();
    kit.describe(&id).unwrap();
    assert_eq!(*shop.asked.lock().unwrap(), 0, "what needs no sound waits for none");
    kit.execute(&id, "grid.exportPgm", Map::new(), Origin::User).unwrap();
    assert_eq!((*heard(), *shop.asked.lock().unwrap()), (true, 3));

    let (mut kit, _shop, id) = opened("resource-background", "sung.grid", None);
    let error = detail(&kit.execute(&id.unwrap(), "grid.exportPgm", Map::new(), Origin::User).unwrap_err());
    assert!(error.contains(TUNE) && error.contains("no connection") && error.contains("the document was not changed"), "{error}");
}

#[test]
fn a_document_is_checked_with_all_its_files_or_with_what_there_is() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-check", "sung chinese.grid", None);
    let id = id.unwrap();
    kit.check(&id).unwrap();
    assert_eq!((*engine(), *heard()), ((false, 1), false));
    *shop.late.lock().unwrap() = Some(0);
    kit.check(&id).unwrap();
    assert_eq!((*engine(), *heard()), ((true, 1), true), "checked once, with the font");
}

#[test]
fn a_command_that_only_reads_runs_once_with_the_documents_fonts() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut kit, shop, id) = opened("resource-read", "chinese.grid", None);
    let id = id.unwrap();
    kit.execute(&id, "grid.exportPgm", Map::new(), Origin::User).unwrap();
    assert!(!engine().0, "it is answered with what there is");
    *shop.late.lock().unwrap() = Some(1);
    kit.execute(&id, "grid.exportPgm", Map::new(), Origin::User).unwrap();
    assert!(engine().0);
}

#[test]
fn a_kits_tests_take_the_files_from_its_repository() {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let checkouts = scratch("sources");
    let repo = checkouts.join("kition-letters");
    std::fs::create_dir_all(&repo).unwrap();
    let text = json!({"format": 1, "files": [
        {"path": SONG, "sha256": sha256_of(BYTES), "size": BYTES.len(), "install": "use", "license": {"id": "OFL-1.1", "text": "fonts/song/OFL.txt"}},
    ]});
    std::fs::write(repo.join("resources.lock.json"), text.to_string()).unwrap();
    // In the kition-resources checkout beside the kit's.
    std::fs::create_dir_all(checkouts.join("kition-resources/fonts/song")).unwrap();
    std::fs::write(checkouts.join("kition-resources").join(SONG), BYTES).unwrap();
    engine().0 = false;
    assert_eq!(give_resources::<Lettered>(&repo), Ok(1));
    assert!(std::mem::take(&mut engine().0));
}
