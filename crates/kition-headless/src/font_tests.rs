//! Engine contract E9b: a host that serves `fonts` lends the families a document uses, once the
//! document opened and after a command that made it use another, and the engine gets each file
//! once, all of one call at once; the families the host can lend reach the engine before any.
//! What a command needs while it runs is lent before it does, and a host that failed is asked again.
//! A host that does not serve `fonts` is never asked. Before, a headless kit had only its own fonts.

use std::sync::Mutex;

use grid_kit::GridDocument;
use kition_kit::fonts::{FontFamilyEntry, FontFile, FontUse};
use kition_kit_host::fonts::{FontFace, FontSource, HostFonts};
use kition_kit_server::HostCall;

use super::*;
use crate::test_support::lent_turn;

/// What the engine was given: the families the host can lend, and each `add_fonts` call.
static GIVEN: Mutex<(Vec<FontFamilyEntry>, Vec<Vec<FontFile>>)> = Mutex::new((Vec::new(), Vec::new()));

/// How many `add_fonts` calls the engine had got when each `grid.set` ran.
static AT_COMMAND: Mutex<Vec<usize>> = Mutex::new(Vec::new());

/// The grey a cell is set to by a command that writes in "Ink Brush", which the document does not use.
const INK: u64 = 5;

/// How many `add_fonts` calls the engine had got each time the document heard that fonts came.
static AT_CAME: Mutex<Vec<usize>> = Mutex::new(Vec::new());

/// The grid kit, using "Test Song", and "Late Serif" too once a cell was set black.
struct Fonted(GridDocument, bool);

impl KitDocument for Fonted {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        GridDocument::open(name, bytes).map(|grid| Self(grid, false))
    }
    fn create(name: &str, width: u32, height: u32) -> Result<Self, String> {
        GridDocument::create(name, width, height).map(|grid| Self(grid, false))
    }
    fn width(&self) -> u32 {
        self.0.width()
    }
    fn height(&self) -> u32 {
        self.0.height()
    }
    fn revision(&self) -> u64 {
        self.0.revision()
    }
    fn dirty(&self) -> bool {
        self.0.dirty()
    }
    fn render(&self, x: f64, y: f64, scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.0.render(x, y, scale, width, height)
    }
    fn render_area(&self, x0: i32, y0: i32, x1: i32, y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.0.render_area(x0, y0, x1, y1, width, height)
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        self.1 |= command == "grid.set" && params["grey"] == 0;
        let given = GIVEN.lock().unwrap_or_else(PoisonError::into_inner).1.len();
        AT_COMMAND.lock().unwrap_or_else(PoisonError::into_inner).push(given);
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
    fn font_families(&self) -> Vec<FontUse> {
        let mut families = vec![FontUse::family("Test Song"), FontUse { weight: Some(700), ..FontUse::family("Test Song") }];
        if self.1 {
            families.push(FontUse::family("Late Serif"));
        }
        families
    }
    fn command_fonts(&self, command: &str, params: &Value) -> Vec<FontUse> {
        if command == "grid.set" && params["grey"] == INK { vec![FontUse::family("Ink Brush")] } else { Vec::new() }
    }
    fn add_fonts(files: Vec<FontFile>) -> usize {
        let count = files.len();
        GIVEN.lock().unwrap_or_else(PoisonError::into_inner).1.push(files);
        count
    }
    fn resources_came(&mut self) {
        let given = GIVEN.lock().unwrap_or_else(PoisonError::into_inner).1.len();
        AT_CAME.lock().unwrap_or_else(PoisonError::into_inner).push(given);
    }
    fn set_font_families(families: &[FontFamilyEntry]) {
        GIVEN.lock().unwrap_or_else(PoisonError::into_inner).0 = families.to_vec();
    }
}

/// "Test Song" (a regular and a bold face in one collection), "Late Serif", and "Ink Brush", which
/// the list leaves out.
struct TwoFonts(std::path::PathBuf);

impl FontSource for TwoFonts {
    fn families(&self) -> Vec<FontFamilyEntry> {
        vec![
            FontFamilyEntry { font_family: "Late Serif".into(), local_name: None },
            FontFamilyEntry { font_family: "Test Song".into(), local_name: Some("测试宋体".into()) },
        ]
    }
    fn faces(&self, wanted: &FontUse) -> Vec<FontFace> {
        let face = |file: &str, font_family: &str, weight: u16, index: u32| FontFace {
            path: self.0.join(file),
            font_family: font_family.into(),
            weight,
            italic: false,
            index,
        };
        let faces = match wanted.font_family.as_str() {
            "Test Song" => vec![face("song.ttc", "Test Song", 400, 0), face("song.ttc", "Test Song", 700, 1)],
            "Late Serif" => vec![face("late.ttf", "Late Serif", 400, 0)],
            "Ink Brush" => vec![face("ink.ttf", "Ink Brush", 400, 0)],
            _ => Vec::new(),
        };
        kition_kit_host::fonts::nearest(faces, wanted)
    }
}

/// The folder's files and the fonts of `fonts`, as one host; every `fonts.*` call is counted, and
/// fails while its method is in `failing`.
struct FontHost {
    folder: HostFolder,
    fonts: HostFonts,
    calls: Mutex<Vec<String>>,
    failing: Mutex<Vec<&'static str>>,
}

impl FontHost {
    fn new(root: &std::path::Path) -> Arc<Self> {
        let folder = HostFolder::new(&root.join("work")).unwrap();
        let fonts = HostFonts::new(Arc::new(TwoFonts(root.join("fonts"))));
        Arc::new(Self { folder, fonts, calls: Mutex::default(), failing: Mutex::default() })
    }

    fn count(&self, method: &str) -> usize {
        self.calls.lock().unwrap().iter().filter(|call| *call == method).count()
    }
}

impl HostCall for FontHost {
    fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        match self.fonts.serve(method, params.clone()) {
            Some(answer) => {
                self.calls.lock().unwrap_or_else(PoisonError::into_inner).push(method.to_owned());
                if self.failing.lock().unwrap_or_else(PoisonError::into_inner).contains(&method) {
                    return Err(RpcError::internal("the host is starting"));
                }
                answer
            }
            None => kition_kit_host::HostService::serve(self.folder.files(), method, params),
        }
    }
}

fn kit() -> Headless<Fonted> {
    Headless::<Fonted>::new(KitInfo::from_manifest(include_str!("../../../examples/grid-kit/kit.json"), &[], &[]).unwrap())
}

/// A folder with the document `work/a.grid` and the fonts, and nothing given to the engine yet.
fn prepared(name: &str) -> std::path::PathBuf {
    *GIVEN.lock().unwrap() = Default::default();
    AT_COMMAND.lock().unwrap().clear();
    let root = scratch(name);
    std::fs::create_dir_all(root.join("work")).unwrap();
    std::fs::create_dir_all(root.join("fonts")).unwrap();
    std::fs::write(root.join("work/a.grid"), GridDocument::create("a.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    for (file, bytes) in [("song.ttc", "song"), ("late.ttf", "late"), ("ink.ttf", "ink")] {
        std::fs::write(root.join("fonts").join(file), bytes).unwrap();
    }
    root
}

fn set_grey(kit: &mut Headless<Fonted>, id: &str, grey: u64) {
    let params = Map::from_iter([("x".into(), json!(0)), ("y".into(), json!(0)), ("grey".into(), json!(grey))]);
    kit.execute(id, "grid.set", params, Origin::User).unwrap();
}

/// The font files the engine was given, call by call.
fn given() -> Vec<Vec<String>> {
    let calls = &GIVEN.lock().unwrap().1;
    calls.iter().map(|files| files.iter().map(|file| String::from_utf8_lossy(&file.bytes).into_owned()).collect()).collect()
}

#[test]
fn a_host_lends_the_fonts_a_document_uses_once_each() {
    let _turn = lent_turn();
    *GIVEN.lock().unwrap() = Default::default();
    let root = scratch("lent-fonts");
    let fonts = root.join("fonts");
    std::fs::create_dir_all(root.join("work")).unwrap();
    std::fs::create_dir_all(&fonts).unwrap();
    std::fs::write(root.join("work/a.grid"), GridDocument::create("a.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    std::fs::write(fonts.join("song.ttc"), vec![7u8; FILE_CHUNK + 5]).unwrap();
    std::fs::write(fonts.join("late.ttf"), b"late").unwrap();

    let host = FontHost::new(&root);
    let mut kit = kit();
    kit.set_host(Host::new(vec!["storage".into(), "fonts".into()], Arc::clone(&host) as Arc<dyn HostCall>));
    let info = kit.open(OpenRequest { file: &host.folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();

    {
        let given = GIVEN.lock().unwrap();
        assert_eq!(given.0.len(), 2, "the families the host can lend, before any font");
        assert_eq!(given.1.len(), 1, "one call with every face the document uses");
        let files: Vec<(usize, Vec<u32>)> = given.1[0].iter().map(|file| (file.bytes.len(), file.indices.clone())).collect();
        assert_eq!(files, [(FILE_CHUNK + 5, vec![0, 1])], "a file longer than one read, read whole and once, for both faces");
    }

    // A command that leaves the families as they were asks for nothing.
    kit.execute(&info.id, "grid.set", Map::from_iter([("x".into(), json!(1)), ("y".into(), json!(1)), ("grey".into(), json!(9))]), Origin::User)
        .unwrap();
    assert_eq!(GIVEN.lock().unwrap().1.len(), 1);
    // One that makes the document use another family has it lent, and only it.
    kit.execute(&info.id, "grid.set", Map::from_iter([("x".into(), json!(0)), ("y".into(), json!(0)), ("grey".into(), json!(0))]), Origin::User)
        .unwrap();
    {
        let given = GIVEN.lock().unwrap();
        assert_eq!(given.1.len(), 2);
        assert_eq!(given.1[1], [FontFile { bytes: b"late".to_vec(), indices: vec![0] }]);
    }
    // A second document asks only for what no document asked for before: nothing here.
    kit.open(OpenRequest { file: &host.folder.file("b.grid").unwrap(), read_only: false, create: Some(("grid", None)) }).unwrap();
    assert_eq!(GIVEN.lock().unwrap().1.len(), 2);
    let calls = host.calls.lock().unwrap().clone();
    assert_eq!(calls.iter().filter(|call| *call == "fonts.list").count(), 1, "{calls:?}");
    assert_eq!(calls.iter().filter(|call| *call == "fonts.match").count(), 2, "{calls:?}");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_host_that_lends_no_fonts_is_never_asked() {
    let _turn = lent_turn();
    *GIVEN.lock().unwrap() = Default::default();
    let root = scratch("no-fonts");
    std::fs::write(root.join("a.grid"), GridDocument::create("a.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    let folder = HostFolder::new(&root).unwrap();
    let mut kit = kit();
    kit.set_host(folder.host());
    kit.open(OpenRequest { file: &folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();
    let given = GIVEN.lock().unwrap();
    assert!(given.0.is_empty() && given.1.is_empty(), "the document keeps the kit's own fonts");
    let _ = std::fs::remove_dir_all(root);
}

/// A command that draws or writes text in a family the document does not use (`page.addText`) could
/// only refuse it, or draw it in another font: the engine was asked after the command, never before.
#[test]
fn what_a_command_needs_is_lent_before_it_runs() {
    let _turn = lent_turn();
    let root = prepared("command-fonts");
    let host = FontHost::new(&root);
    let mut kit = kit();
    kit.set_host(Host::new(vec!["storage".into(), "fonts".into()], Arc::clone(&host) as Arc<dyn HostCall>));
    let info = kit.open(OpenRequest { file: &host.folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();
    assert_eq!(given(), [["song"]]);

    set_grey(&mut kit, &info.id, 9);
    set_grey(&mut kit, &info.id, INK);
    assert_eq!(given(), [["song"], ["ink"]]);
    assert_eq!(*AT_COMMAND.lock().unwrap(), [1, 2], "the engine had the font when the command that needs it ran");
    set_grey(&mut kit, &info.id, INK);
    assert_eq!(host.count("fonts.match"), 2, "the host was asked for it once");

    // A command that is refused asks for nothing.
    let unknown = Map::from_iter([("grey".into(), json!(INK)), ("nowhere".into(), json!(1))]);
    assert!(kit.execute(&info.id, "grid.set", unknown, Origin::Agent).is_err());
    assert_eq!(host.count("fonts.match"), 2);
    let _ = std::fs::remove_dir_all(root);
}

/// A document that keeps what it drew of a text draws it again with the font that came.
#[test]
fn a_document_hears_that_resources_came() {
    let _turn = lent_turn();
    let root = prepared("fonts-came");
    AT_CAME.lock().unwrap().clear();
    let host = FontHost::new(&root);
    let mut kit = kit();
    kit.set_host(Host::new(vec!["storage".into(), "fonts".into()], Arc::clone(&host) as Arc<dyn HostCall>));
    let info = kit.open(OpenRequest { file: &host.folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();
    set_grey(&mut kit, &info.id, 9);
    assert_eq!(*AT_CAME.lock().unwrap(), [1], "once it opened, with every font that came; not after a command that needs none");
    set_grey(&mut kit, &info.id, INK);
    set_grey(&mut kit, &info.id, 0);
    assert_eq!(*AT_CAME.lock().unwrap(), [1, 2, 3], "before the command that needs one, and after the one that made it use another");
    let _ = std::fs::remove_dir_all(root);
}

/// A batch's operations that are no command can create text too: they are asked about as the batch.
#[test]
fn a_batch_is_asked_about_command_by_command_and_once_for_the_rest() {
    let command = json!({"op": "command", "id": "grid.set", "params": {"grey": INK}});
    let create = json!({"op": "create", "type": "Text", "props": {"text": "a"}});
    let only_commands = json!({"documentId": "a", "ops": [command]});
    assert_eq!(batch_fonts_asked(&only_commands), [("grid.set", &json!({"grey": INK}))]);
    let mixed = json!({"documentId": "a", "ops": [create, command, create]});
    assert_eq!(batch_fonts_asked(&mixed), [("grid.set", &json!({"grey": INK})), ("model.batch", &mixed)]);
    assert!(batch_fonts_asked(&json!({"documentId": "a"})).is_empty());
}

/// One failed answer (a host still starting, a file busy for a moment) must not cost the document
/// its fonts for as long as the kit runs.
#[test]
fn a_host_that_failed_is_asked_again() {
    let _turn = lent_turn();
    for failing in ["fonts.match", "fonts.read"] {
        let root = prepared("failed-fonts");
        let host = FontHost::new(&root);
        *host.failing.lock().unwrap() = vec!["fonts.list", failing];
        let mut kit = kit();
        kit.set_host(Host::new(vec!["storage".into(), "fonts".into()], Arc::clone(&host) as Arc<dyn HostCall>));
        let info = kit.open(OpenRequest { file: &host.folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();
        assert!(given().is_empty() && GIVEN.lock().unwrap().0.is_empty(), "{failing}: the document opens with the kit's own fonts");

        host.failing.lock().unwrap().clear();
        set_grey(&mut kit, &info.id, 9);
        assert_eq!(given(), [["song"]], "{failing}: the next change asks again");
        assert_eq!(GIVEN.lock().unwrap().0.len(), 2, "and for the list");
        set_grey(&mut kit, &info.id, 8);
        assert_eq!((host.count("fonts.match"), host.count("fonts.list")), (2, 2), "{failing}: once it answered, never again");
        let _ = std::fs::remove_dir_all(root);
    }
}

/// Engine contract E9c: what a kit brings are files beside its executable, read by path when they are
/// needed. Nothing outside that folder can be named.
#[test]
fn what_a_kit_brings_is_read_from_the_folder_beside_it() {
    let root = scratch("package-resources");
    let folder = root.join("resources");
    assert!(package_resources_in(folder.clone()).is_none(), "a kit with all of it compiled in has no such folder");
    std::fs::create_dir_all(folder.join("fonts")).unwrap();
    std::fs::write(folder.join("fonts/Song.ttf"), b"song").unwrap();
    std::fs::write(root.join("secret"), b"secret").unwrap();
    let read = package_resources_in(folder).unwrap();
    assert_eq!(read("fonts/Song.ttf"), Some(b"song".to_vec()));
    for path in ["Song.ttf", "fonts/Gone.ttf", "../secret", "..", "", "fonts", "fonts/../../secret"] {
        assert_eq!(read(path), None, "{path}");
    }
    let _ = std::fs::remove_dir_all(root);
}

/// An empty folder of this test process's own.
pub(crate) fn scratch(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("kition-headless-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::canonicalize(root).unwrap()
}
