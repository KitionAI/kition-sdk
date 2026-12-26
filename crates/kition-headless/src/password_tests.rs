//! `regressions/issue-open-with-a-password`: a file that is encrypted asks for its password, and
//! the kit tells a missing one, a wrong one and a damaged file apart (engine contract E25).

use grid_kit::GridDocument;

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
                let read = Self::open(name, file).map_err(OpenError::Unreadable)?;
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

#[test]
fn an_encrypted_file_opens_with_its_password_only() {
    let _turn = lent_turn();
    let root = std::env::temp_dir().join(format!("kition-headless-password-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.grid"), locked("tiger", 2)).unwrap();
    std::fs::write(root.join("torn.grid"), b"locked:tiger\nnot a grid").unwrap();
    std::fs::write(root.join("plain.grid"), GridDocument::create("plain.grid", 2, 2).unwrap().save(None).unwrap()).unwrap();
    let mut kit = Headless::<Locked>::new(KitInfo::from_manifest(include_str!("../../../examples/grid-kit/kit.json"), &[], &[]).unwrap());
    let folder = HostFolder::new(&root).unwrap();
    kit.set_host(folder.host());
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
