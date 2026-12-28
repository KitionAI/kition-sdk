//! `kition doctor`: each check, and the command that fixes a failed one. A kit that answers
//! `kit.initialize` is the mock kit (`kition-kit-mock`, built with the workspace; when it is
//! missing locally that part says so and passes, CI requires it); a kit that does not start is a
//! shell script that exits at once.

#![deny(unused_imports)]

mod support;

use std::path::Path;

use serde_json::Value;
use support::{kit_folder, kition, run, workspace_binary};

fn check<'a>(report: &'a Value, name: &str) -> &'a Value {
    report["checks"].as_array().unwrap().iter().find(|check| check["name"] == name).unwrap_or_else(|| panic!("no check {name}: {report}"))
}

fn doctor(home: &Path, person: &Path, path: &str, index: &str) -> (bool, Value, String) {
    let (ok, out, err) =
        run(kition(home).args(["doctor", "--json"]).env("PATH", path).env("HOME", person).env("KITION_INDEX", index).current_dir(person));
    (ok, serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}{err}")), err)
}

#[test]
fn doctor_reports_each_check_and_how_to_fix_a_failed_one() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let person = dir.path().join("person");
    std::fs::create_dir_all(&person).unwrap();
    let missing = dir.path().join("no-index.json").display().to_string();
    let bare = std::env::join_paths([Path::new("/usr/bin"), Path::new("/bin")]).unwrap().to_string_lossy().into_owned();

    let (ok, report, _) = doctor(&home, &person, &bare, &missing);
    assert!(!ok, "{report}");
    assert_eq!(report["ok"], false);
    assert_eq!(report["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(report["protocol"], "kition-kit/1");
    assert_eq!(check(&report, "home")["status"], "ok", "a home not made yet can be: {report}");
    assert!(!home.exists(), "the doctor makes nothing");
    let path = check(&report, "PATH");
    assert_eq!(path["status"], "fail");
    assert!(path["fix"].as_str().unwrap().contains("PATH"), "{path}");
    let index = check(&report, "index");
    assert_eq!(index["status"], "fail");
    assert!(index["fix"].as_str().unwrap().contains("KITION_INDEX"), "{index}");
    assert_eq!(check(&report, "kits")["status"], "info");
    assert_eq!(check(&report, "agent claude")["status"], "info");
    assert_eq!(check(&report, "agent cursor")["status"], "info");

    // A readable index, this kition's folder on the PATH, and kits installed.
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let index = support::IndexBuilder::new().write(&served).display().to_string();
    let kition_dir = Path::new(env!("CARGO_BIN_EXE_kition")).parent().unwrap().to_path_buf();
    let path = std::env::join_paths([kition_dir.as_path(), Path::new("/usr/bin"), Path::new("/bin")]).unwrap().to_string_lossy().into_owned();
    let mock = workspace_binary("kition-kit-mock");
    if let Some(mock) = &mock {
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../kition-kit-mock/kit.json")).unwrap()).unwrap();
        let folder = kit_folder(dir.path(), "mock-build", &manifest, &std::fs::read(mock).unwrap());
        let (ok, _, err) = run(kition(&home).args(["kit", "add"]).arg(&folder));
        assert!(ok, "{err}");
    } else {
        eprintln!("kition-kit-mock is not built: the kit that starts is skipped");
    }
    #[cfg(unix)]
    {
        let broken = support::manifest("broken", "1.0.0", "kition-kit/1", "kbroken", "kition-broken");
        let folder = kit_folder(dir.path(), "broken-build", &broken, b"#!/bin/sh\nexit 3\n");
        let (ok, _, err) = run(kition(&home).args(["kit", "add"]).arg(&folder));
        assert!(ok, "{err}");
        let (ok, report, _) = doctor(&home, &person, &path, &index);
        assert!(!ok, "{report}");
        let broken = check(&report, "kit broken");
        assert_eq!(broken["status"], "fail", "{broken}");
        assert!(broken["detail"].as_str().unwrap().contains("did not start"), "{broken}");
        assert!(broken["fix"].as_str().unwrap().contains("kition kit remove broken"), "{broken}");
        let (ok, _, err) = run(kition(&home).args(["kit", "remove", "broken"]));
        assert!(ok, "{err}");
    }

    let (ok, report, err) = doctor(&home, &person, &path, &index);
    assert!(ok, "{report}{err}");
    assert_eq!(check(&report, "PATH")["status"], "ok");
    assert_eq!(check(&report, "index")["status"], "ok");
    if mock.is_some() {
        let mock = check(&report, "kit mock");
        assert_eq!(mock["status"], "ok", "{mock}");
        assert!(mock["detail"].as_str().unwrap().contains("0.0.0 answers kit.initialize"), "{mock}");
    }

    // The index read before, unreachable now: a warning with its age, not a failure.
    std::fs::remove_file(served.join("kits-index.json")).unwrap();
    let (ok, report, _) = doctor(&home, &person, &path, &index);
    assert!(ok, "{report}");
    let stale = check(&report, "index");
    assert_eq!(stale["status"], "warn");
    assert!(stale["detail"].as_str().unwrap().contains("using the copy read"), "{stale}");

    let (ok, out, _) = run(kition(&home).arg("doctor").env("PATH", &bare).env("HOME", &person).env("KITION_INDEX", &missing));
    assert!(!ok && out.contains("fail") && out.contains("fix: ") && out.contains("checks failed"), "{out}");
}

/// Started by the npm package, the PATH check looks for npm's `kition` command, not the folder in
/// node_modules that holds the executable; through npx there is no command to look for, and that
/// is information, not a failure.
#[test]
fn doctor_checks_the_npm_command_on_the_path() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let person = dir.path().join("person");
    std::fs::create_dir_all(&person).unwrap();
    let missing = dir.path().join("no-index.json").display().to_string();
    let exe = std::path::absolute(env!("CARGO_BIN_EXE_kition")).unwrap();
    let npm_bin = dir.path().join("npm").join("bin");
    std::fs::create_dir_all(&npm_bin).unwrap();
    let shim = npm_bin.join("kition");
    std::fs::write(&shim, "").unwrap();
    let path_check = |launcher: serde_json::Value, path: &str| {
        let (_, out, err) = run(kition(&home)
            .args(["doctor", "--json"])
            .env("PATH", path)
            .env("HOME", &person)
            .env("KITION_INDEX", &missing)
            .env("KITION_LAUNCHER", launcher.to_string())
            .current_dir(&person));
        let report: Value = serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}{err}"));
        check(&report, "PATH").clone()
    };
    let global = serde_json::json!({ "via": "npm", "command": [shim], "executable": exe });
    let bare = "/usr/bin:/bin".to_owned();
    let with_npm = std::env::join_paths([npm_bin.as_path(), Path::new("/usr/bin"), Path::new("/bin")]).unwrap().to_string_lossy().into_owned();

    let found = path_check(global.clone(), &with_npm);
    assert_eq!(found["status"], "ok", "npm's command folder on the PATH is enough: {found}");
    assert!(found["detail"].as_str().unwrap().contains("npm's folder of global commands"), "{found}");
    let lost = path_check(global, &bare);
    assert_eq!(lost["status"], "fail", "{lost}");
    assert!(lost["fix"].as_str().unwrap().contains(&npm_bin.display().to_string()), "the fix names npm's folder, not node_modules: {lost}");

    let npx = path_check(serde_json::json!({ "via": "npx", "command": ["npx", "-y", "@kition/cli"], "executable": exe }), &bare);
    assert_eq!(npx["status"], "info", "{npx}");
    assert!(npx["detail"].as_str().unwrap().contains("npx -y @kition/cli"), "{npx}");
    assert!(npx["fix"].as_str().unwrap().contains("npm install -g @kition/cli"), "{npx}");

    let project = dir.path().join("app/node_modules/.bin/kition");
    let local = path_check(serde_json::json!({ "via": "npm", "command": [project], "executable": exe }), &bare);
    assert_eq!(local["status"], "info", "{local}");
    assert!(local["detail"].as_str().unwrap().contains("a project's node_modules"), "{local}");
}

/// Where Kition Desktop is: the kition it brings, the one a terminal starts, another's here that is not
/// started to ask it, and a kit pinned to another version than it wants. None of it fails the doctor.
#[cfg(unix)]
#[test]
fn doctor_names_the_kition_a_terminal_starts_beside_kition_desktop() {
    use kition_cli::home::{Home, platform};
    use kition_cli::store::Store;

    let dir = tempfile::tempdir().unwrap();
    let (home, person) = (dir.path().join("home"), dir.path().join("person"));
    std::fs::create_dir_all(&person).unwrap();
    let index = support::IndexBuilder::new().write(dir.path()).display().to_string();
    let started = dir.path().join("started");
    let script = format!("#!/bin/sh\necho started >> '{}'\necho 'kition 0.1.0 old'\n", started.display());
    let old = support::kit_folder(dir.path(), "old", &serde_json::json!({ "headless": { "executable": "kition" } }), script.as_bytes());
    let own = Path::new(env!("CARGO_BIN_EXE_kition")).parent().unwrap();
    let path = std::env::join_paths([old.as_path(), own, Path::new("/usr/bin"), Path::new("/bin")]).unwrap().into_string().unwrap();
    let (_, report, _) = doctor(&home, &person, &path, &index);
    let names =
        |report: &Value| report["checks"].as_array().unwrap().iter().filter(|check| check["name"].as_str().unwrap().starts_with("desktop")).count();
    assert_eq!(names(&report), 0, "no Kition Desktop: {report}");

    let app = dir.path().join("Kition");
    std::fs::write(&app, "").unwrap();
    let file = include_str!("fixtures/host-pins/host.json").replace("{platform}", &platform());
    let mut file: Value = serde_json::from_str(&file).unwrap();
    file["executable"] = serde_json::json!(app);
    std::fs::create_dir_all(home.join("kits/note")).unwrap();
    std::fs::write(home.join("kits/host.json"), file.to_string()).unwrap();
    let (ok, report, _) = doctor(&home, &person, &path, &index);
    assert!(ok, "{report}");
    let brought = check(&report, "desktop");
    assert_eq!(brought["status"], "warn", "{brought}");
    assert!(brought["fix"].as_str().unwrap().contains("Settings, AI apps"), "{brought}");

    let bin = home.join("desktop/bin");
    let (version, entry) = (env!("CARGO_PKG_VERSION"), bin.join("kition"));
    let program = bin.join(version).join("kition");
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    std::fs::write(bin.join("current"), format!("{version}\n")).unwrap();
    let built = env!("CARGO_BIN_EXE_kition");
    std::fs::hard_link(built, &program).or_else(|_| std::fs::copy(built, &program).map(|_| ())).unwrap();
    // One that may be run and is no kition.
    std::fs::write(&entry, "").unwrap();
    std::fs::set_permissions(&entry, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let (ok, report, _) = doctor(&home, &person, &path, &index);
    let brought = check(&report, "desktop");
    assert!(ok && brought["status"] == "warn" && brought["detail"].as_str().unwrap().contains("does not start"), "{brought}");
    std::fs::remove_file(&entry).unwrap();
    std::os::unix::fs::symlink(&program, &entry).unwrap();
    // A kit that answers, at a version of the person's.
    let mock = workspace_binary("kition-kit-mock").expect("build kition-kit-mock first (cargo build -p kition-kit-mock)");
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../kition-kit-mock/kit.json")).unwrap()).unwrap();
    let folder = kit_folder(dir.path(), "mock-build", &manifest, &std::fs::read(mock).unwrap());
    assert!(run(kition(&home).args(["kit", "add"]).arg(&folder)).0);
    let store = Store::new(Home::at(&home));
    let there = store.kit("mock").unwrap().in_use().unwrap().version.clone();
    store.pin("mock", Some(&there)).unwrap();
    file["kits"]["mock"] = file["kits"]["note"].clone();
    file["kits"]["mock"]["program"]["package"] = serde_json::json!(format!("@kition/mock-{}", platform()));
    std::fs::write(home.join("kits/host.json"), file.to_string()).unwrap();
    let (ok, report, _) = doctor(&home, &person, &path, &index);
    assert!(ok, "{report}");
    let brought = check(&report, "desktop");
    assert!(brought["status"] == "ok" && brought["detail"].as_str().unwrap().contains(&format!("brings kition {version}")), "{brought}");
    let terminal = check(&report, "desktop terminal");
    assert_eq!(terminal["status"], "info", "{terminal}");
    let detail = terminal["detail"].as_str().unwrap();
    assert!(detail.contains(&old.join("kition").display().to_string()) && detail.contains("its version is not known"), "{terminal}");
    let pinned = check(&report, "desktop mock");
    assert_eq!(pinned["status"], "warn", "{pinned}");
    assert_eq!(pinned["fix"], "kition kit install mock", "{pinned}");

    // npm's says its version where it is.
    let package = old.join("node_modules/@kition/cli");
    std::fs::create_dir_all(&package).unwrap();
    std::fs::write(package.join("package.json"), r#"{ "name": "@kition/cli", "version": "0.1.0" }"#).unwrap();
    let (_, report, _) = doctor(&home, &person, &path, &index);
    let terminal = check(&report, "desktop terminal");
    assert!(terminal["detail"].as_str().unwrap().contains("(kition 0.1.0)"), "{terminal}");
    // Kition Desktop's by another path.
    let link = dir.path().join("links");
    std::fs::create_dir_all(&link).unwrap();
    std::os::unix::fs::symlink(&entry, link.join("kition")).unwrap();
    let path = std::env::join_paths([link.as_path(), Path::new("/usr/bin"), Path::new("/bin")]).unwrap().into_string().unwrap();
    let (_, report, _) = doctor(&home, &person, &path, &index);
    assert_eq!(check(&report, "desktop terminal")["status"], "ok", "{report}");
    assert!(!started.exists(), "a program that was only found on the PATH was started");
}
