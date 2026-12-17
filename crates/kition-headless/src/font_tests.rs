//! Engine contract E9b: a host that serves `fonts` lends the families a document uses, once the
//! document opened and after a command that made it use another, and the engine gets each file
//! once, all of one call at once; the families the host can lend reach the engine before any.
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
    fn add_fonts(files: Vec<FontFile>) -> usize {
        let count = files.len();
        GIVEN.lock().unwrap_or_else(PoisonError::into_inner).1.push(files);
        count
    }
    fn set_font_families(families: &[FontFamilyEntry]) {
        GIVEN.lock().unwrap_or_else(PoisonError::into_inner).0 = families.to_vec();
    }
}

/// Two font files: "Test Song" (a regular and a bold face in one collection) and "Late Serif".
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
            _ => Vec::new(),
        };
        kition_kit_host::fonts::nearest(faces, wanted)
    }
}

/// The folder's files and the fonts of `fonts`, as one host; every `fonts.*` call is counted.
struct FontHost {
    folder: HostFolder,
    fonts: HostFonts,
    calls: Mutex<Vec<String>>,
}

impl HostCall for FontHost {
    fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        match self.fonts.serve(method, params.clone()) {
            Some(answer) => {
                self.calls.lock().unwrap_or_else(PoisonError::into_inner).push(method.to_owned());
                answer
            }
            None => kition_kit_host::HostService::serve(self.folder.files(), method, params),
        }
    }
}

fn kit() -> Headless<Fonted> {
    Headless::<Fonted>::new(KitInfo::from_manifest(include_str!("../../../examples/grid-kit/kit.json"), &[], &[]).unwrap())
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

    let folder = HostFolder::new(&root.join("work")).unwrap();
    let host = Arc::new(FontHost { folder, fonts: HostFonts::new(Arc::new(TwoFonts(fonts))), calls: Mutex::default() });
    let mut kit = kit();
    kit.set_host(Host::new(vec!["storage".into(), "fonts".into()], Arc::clone(&host) as Arc<dyn HostCall>));
    let info = kit.open(OpenRequest { file: &host.folder.file("a.grid").unwrap(), read_only: false, create: None }).unwrap();

    {
        let given = GIVEN.lock().unwrap();
        assert_eq!(given.0.len(), 2, "the families the host can lend, before any font");
        assert_eq!(given.1.len(), 1, "one call with every face the document uses");
        let faces: Vec<(usize, Option<u32>)> = given.1[0].iter().map(|file| (file.bytes.len(), file.index)).collect();
        assert_eq!(faces, [(FILE_CHUNK + 5, Some(0)), (FILE_CHUNK + 5, Some(1))], "a file longer than one read, read whole, for both faces");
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
        assert_eq!(given.1[1], [FontFile { bytes: b"late".to_vec(), index: Some(0) }]);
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

/// An empty folder of this test process's own.
fn scratch(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("kition-headless-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::canonicalize(root).unwrap()
}
