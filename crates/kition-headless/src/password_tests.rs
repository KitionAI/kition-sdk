//! `regressions/issue-open-with-a-password`: a file that is encrypted asks for its password, and
//! the kit tells a missing one, a wrong one and a damaged file apart (engine contract E25).

use std::path::PathBuf;

use grid_kit::GridDocument;
use kition_kit_host::HostService;

use super::*;
use crate::test_support::lent_turn;

/// The grid kit with files that are `locked:<password>\n<a grid>`.
struct Locked {
    grid: GridDocument,
    password: Option<String>,
}

fn locked(password: &str, side: u32) -> Vec<u8> {
    let mut file = format!("locked:{password}\n").into_bytes();
    file.extend(GridDocument::create("a.grid", side, side).unwrap().save(None).unwrap());
    file
}

impl KitDocument for Locked {
    fn open(name: &str, bytes: &[u8]) -> Result<Self, String> {
        GridDocument::open(name, bytes).map(|grid| Self { grid, password: None })
    }
    fn open_with_password(name: &str, bytes: &[u8], password: Option<&str>) -> Result<Self, OpenError> {
        let held = bytes.strip_prefix(b"locked:").and_then(|rest| {
            let end = rest.iter().position(|byte| *byte == b'\n')?;
            Some((std::str::from_utf8(&rest[..end]).ok()?, &rest[end + 1..]))
        });
        let Some((held, file)) = held else { return Self::open(name, bytes).map_err(OpenError::Unreadable) };
        match password {
            None => Err(OpenError::PasswordRequired),
            Some(given) if given != held => Err(OpenError::PasswordIncorrect),
            Some(given) => {
                // An engine whose message repeats the password, which nobody may read.
                let read = Self::open(name, file).map_err(|why| OpenError::Unreadable(format!("{why} (opened with {given})")))?;
                Ok(Self { password: Some(given.to_owned()), ..read })
            }
        }
    }
    fn encrypted(&self) -> bool {
        self.password.is_some()
    }
    fn create(name: &str, width: u32, height: u32) -> Result<Self, String> {
        GridDocument::create(name, width, height).map(|grid| Self { grid, password: None })
    }
    fn width(&self) -> u32 {
        self.grid.width()
    }
    fn height(&self) -> u32 {
        self.grid.height()
    }
    fn revision(&self) -> u64 {
        self.grid.revision()
    }
    fn dirty(&self) -> bool {
        self.grid.dirty()
    }
    fn render(&self, x: f64, y: f64, scale: f64, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.grid.render(x, y, scale, width, height)
    }
    fn render_area(&self, x0: i32, y0: i32, x1: i32, y1: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.grid.render_area(x0, y0, x1, y1, width, height)
    }
    fn execute(&mut self, command: &str, params: Value) -> Result<Value, String> {
        if command == "file.protect" {
            self.password = Some(params["password"].as_str().unwrap_or_default().to_owned());
            return Ok(Value::Null);
        }
        self.grid.execute(command, params)
    }
    fn inspect(&self) -> Result<Value, String> {
        self.grid.inspect()
    }
    fn commands(&self) -> Vec<KitCommand> {
        self.grid.commands()
    }
    fn save(&self, name: Option<&str>) -> Result<Vec<u8>, String> {
        let mut file = self.password.as_ref().map(|password| format!("locked:{password}\n").into_bytes()).unwrap_or_default();
        file.extend(self.grid.save(name)?);
        Ok(file)
    }
    fn mark_saved(&mut self) {
        self.grid.mark_saved();
    }
}

/// A folder of this process for the test `name`, and the kit that serves it.
fn served(name: &str) -> (PathBuf, HostFolder, Headless<Locked>) {
    let root = std::env::temp_dir().join(format!("kition-headless-password-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let mut kit = Headless::<Locked>::new(KitInfo::from_manifest(include_str!("../../../examples/grid-kit/kit.json"), &[], &[]).unwrap());
    let folder = HostFolder::new(&root).unwrap();
    kit.set_host(folder.host());
    (root, folder, kit)
}

#[test]
fn an_encrypted_file_opens_with_its_password_only() {
    let _turn = lent_turn();
    let (root, folder, mut kit) = served("only");
    std::fs::write(root.join("a.grid"), locked("tiger", 2)).unwrap();
    std::fs::write(root.join("torn.grid"), b"locked:tiger\nnot a grid").unwrap();
    std::fs::write(root.join("plain.grid"), GridDocument::create("plain.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    let mut open = |path: &str, password: Option<&str>| {
        let file = folder.file(path).unwrap();
        kit.open_with_password(OpenRequest { file: &file, read_only: false, create: None }, password)
    };

    for (path, password, reason) in [
        ("a.grid", None, ErrorReason::PasswordRequired),
        ("a.grid", Some("lion"), ErrorReason::PasswordIncorrect),
        ("torn.grid", Some("tiger"), ErrorReason::UnsupportedFormat),
    ] {
        let refused = open(path, password).unwrap_err();
        assert_eq!(refused.reason(), Some(reason), "{path} with {password:?}");
        let told = serde_json::to_string(&refused).unwrap();
        assert!(!told.contains("tiger") && !told.contains("lion"), "a refusal holds no password: {told}");
    }
    assert!(!open("plain.grid", Some("tiger")).unwrap().encrypted, "a password a file does not need is ignored");

    let info = open("a.grid", Some("tiger")).unwrap();
    assert!(info.encrypted && !info.dirty);
    // Saved, it still opens only with its password; changed on disk, it is read again with it.
    kit.save(&info.id, None, None).unwrap();
    assert!(std::fs::read(root.join("a.grid")).unwrap().starts_with(b"locked:tiger\n"));
    std::fs::write(root.join("a.grid"), locked("tiger", 3)).unwrap();
    assert!(kit.reload(&info.id).unwrap().encrypted);
    assert_eq!(kit.docs[kit.position(&info.id).unwrap()].doc.width(), 3);
    // Under another password since, it is not read again, and the document stays as it was.
    std::fs::write(root.join("a.grid"), locked("lion", 4)).unwrap();
    assert_eq!(kit.reload(&info.id).unwrap_err().reason(), Some(ErrorReason::PasswordIncorrect));
    assert_eq!(kit.docs[kit.position(&info.id).unwrap()].doc.width(), 3);
    std::fs::remove_dir_all(root).unwrap();
}

/// regressions/issue-password-of-an-open-document: a password given for a document that is open already is
/// tried on its file before anybody keeps it; the right one is what the file is read again with.
#[test]
fn a_password_for_an_open_document_opens_its_file_or_is_refused() {
    let _turn = lent_turn();
    let (root, folder, mut kit) = served("open");
    std::fs::write(root.join("a.grid"), locked("tiger", 2)).unwrap();
    let file = folder.file("a.grid").unwrap();
    let request = || OpenRequest { file: &file, read_only: false, create: None };
    let id = kit.open_with_password(request(), Some("tiger")).unwrap().id;
    let refused = kit.open_with_password(request(), Some("lion")).unwrap_err();
    assert_eq!(refused.reason(), Some(ErrorReason::PasswordIncorrect));
    for right in [None, Some("tiger")] {
        assert_eq!(kit.open_with_password(request(), right).unwrap().id, id, "{right:?}: the document stays open");
    }

    // Replaced by a file with another password: the one given opens it, whatever was held.
    std::fs::write(root.join("a.grid"), locked("lion", 3)).unwrap();
    assert_eq!(kit.open_with_password(request(), None).unwrap_err().reason(), Some(ErrorReason::PasswordIncorrect));
    let id = kit.open_with_password(request(), Some("lion")).unwrap().id;
    assert_eq!(kit.docs[kit.position(&id).unwrap()].doc.width(), 3);
    std::fs::write(root.join("a.grid"), locked("lion", 4)).unwrap();
    assert!(kit.reload(&id).unwrap().encrypted, "and is held for the next time");
    std::fs::remove_dir_all(root).unwrap();
}

const NO_CALL: &str = "this test makes no such call";

/// The object model of a kit that has none: a test sets the calls it makes, and any other fails.
fn no_model_hooks() -> ModelHooks<Locked> {
    fn no_call() -> ModelError {
        ModelError::new(ModelErrorCode::InvalidValue, None, NO_CALL)
    }
    ModelHooks {
        describe: |_, _| Err(no_call()),
        batch: |_, _, _, _| Err(no_call()),
        kdm_state: |_, _| Err(no_call()),
        open: None,
        open_draft: |_, _, _, _| Err(NO_CALL.into()),
        import: |_, _| Err(NO_CALL.into()),
        export: |_, _| Err(NO_CALL.into()),
        add_blobs: |_, _| Err(NO_CALL.into()),
        blobs_since: |_, _| Err(NO_CALL.into()),
    }
}

/// regressions/issue-encrypted-stored-data: the engine is asked as a call runs, so a document that a command
/// just protected gives nothing out beside its file, and takes nothing in.
#[test]
fn an_encrypted_document_gives_out_no_state() {
    let _turn = lent_turn();
    let (root, folder, mut kit) = served("state");
    kit.model = Some(ModelHooks {
        import: |_, _| Ok(()),
        export: |_, _| Ok(vec![7]),
        add_blobs: |_, _| Ok(()),
        blobs_since: |_, _| Ok(Vec::new()),
        ..no_model_hooks()
    });
    kit.data = Some(DataHooks { reconcile: |_, _| Ok(Value::Null), state: |_, _| Ok((vec![7], vec![1])) });
    std::fs::write(root.join("plain.grid"), GridDocument::create("plain.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    let file = folder.file("plain.grid").unwrap();
    let id = kit.open(OpenRequest { file: &file, read_only: false, create: None }).unwrap().id;
    let params = || json!({ "documentId": id, "seq": 0, "changes": base64::encode(&[1]) });
    for method in ["model.export", "model.state", "model.import"] {
        assert!(kit.model(method, params()).is_ok(), "{method} of a plain document");
    }
    let at = kit.position(&id).unwrap();
    kit.docs[at].doc.execute("file.protect", json!({ "password": "tiger" })).unwrap();
    for method in BESIDE_THE_FILE.into_iter().chain(["model.state"]) {
        let refused = kit.model(method, params()).unwrap_err();
        assert_eq!(refused.reason(), Some(ErrorReason::UnsupportedFormat), "{method}");
        assert!(refused.data.unwrap()["detail"].as_str().unwrap().contains("password"), "{method}");
    }
    std::fs::remove_dir_all(root).unwrap();
}

/// A kit whose documents open from no KDM state says that it has no such call, which is another answer
/// than the refusal of one document: a host makes its drafts as copies of the file for the first only.
#[test]
fn a_kit_without_kdm_drafts_has_no_model_open() {
    let _turn = lent_turn();
    let (root, _folder, mut kit) = served("drafts");
    let mut answer = |open: Option<OpenKdmState<Locked>>| {
        kit.model = Some(ModelHooks { open, ..no_model_hooks() });
        kit.model("model.open", json!({ "name": "a.grid", "snapshot": "" })).unwrap_err()
    };
    assert_eq!(answer(None).code, RpcError::METHOD_NOT_FOUND);
    assert_eq!(answer(Some(|_, _, _| Err(NO_KDM_OPEN.into()))).code, RpcError::METHOD_NOT_FOUND);
    assert_eq!(answer(Some(|_, _, _| Err("the state is damaged".into()))).reason(), Some(ErrorReason::UnsupportedFormat));
    std::fs::remove_dir_all(root).unwrap();
}

/// regressions/issue-encrypted-stored-data: a save says whether it gives the file its password, so the host
/// keeps no copy of the file as it was, which anybody could read (D21). A file that had one may be kept.
#[test]
fn a_save_says_that_it_gives_the_file_its_password() {
    struct Heard(HostFolder, std::sync::Mutex<Vec<bool>>);
    impl kition_kit_server::HostCall for Heard {
        fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            if method == "storage.write" {
                self.1.lock().unwrap().push(params.get("protects") == Some(&json!(true)));
            }
            self.0.files().serve(method, params)
        }
    }
    let _turn = lent_turn();
    let (root, folder, mut kit) = served("protects");
    std::fs::write(root.join("plain.grid"), GridDocument::create("plain.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    std::fs::write(root.join("locked.grid"), locked("tiger", 2)).unwrap();
    let (plain, secret) = (folder.file("plain.grid").unwrap(), folder.file("locked.grid").unwrap());
    let heard = std::sync::Arc::new(Heard(folder, std::sync::Mutex::default()));
    kit.set_host(kition_kit_server::Host::new(heard.0.files().services(), heard.clone()));
    let mut open = |file: &str, password| kit.open_with_password(OpenRequest { file, read_only: false, create: None }, password).unwrap().id;
    let (plain, secret) = (open(&plain, None), open(&secret, Some("tiger")));
    let mut save = |id: &str, protect: bool| {
        if protect {
            let at = kit.position(id).unwrap();
            kit.docs[at].doc.execute("file.protect", json!({ "password": "tiger" })).unwrap();
        }
        kit.save(id, None, None).unwrap();
        heard.1.lock().unwrap().drain(..).any(|protects| protects)
    };
    assert!(!save(&plain, false), "nobody needs a password for it");
    assert!(save(&plain, true), "the file that was there opens without one");
    assert!(!save(&plain, false), "this one does not");
    assert!(!save(&secret, false));
    std::fs::remove_dir_all(root).unwrap();
}
