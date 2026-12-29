//! Kits and the kit index from npm registries (`kition_resources::registry`): the first registry that answers
//! serves, a dead one or one serving other bytes passes to the next, a download cut short is
//! taken up where it stopped, and the index comes from the npm package `@kition/kits`.
//! Every registry here is on loopback.

mod support;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use support::{Entry, IndexBuilder, Server, archive, integrity, kit_archive, kition, run};

const P: &str = "kition-kit/1";

fn index_with_fake(dir: &Path) -> String {
    IndexBuilder::new()
        .kit(dir, "fake", "kfake", &[("0.1.0", P, kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", b"the real one"))])
        .write(dir)
        .display()
        .to_string()
}

fn installed(home: &Path) -> Vec<u8> {
    std::fs::read(home.join("kits/fake/0.1.0").join(format!("kition-fake{}", std::env::consts::EXE_SUFFIX))).unwrap_or_default()
}

#[test]
fn a_dead_registry_or_one_serving_other_bytes_passes_to_the_next() {
    let dir = tempfile::tempdir().unwrap();
    let good = dir.path().join("good");
    std::fs::create_dir_all(&good).unwrap();
    let index = index_with_fake(&good);
    let good = Server::start(&good);
    // A mirror that serves other bytes, of the same size, under the same name and version.
    let bad_dir = dir.path().join("bad");
    let path = kition_resources::registry::tarball_path(&format!("@kition/fake-{}", kition_cli::home::platform()), "0.1.0");
    let mut other = std::fs::read(dir.path().join("good").join(&path)).unwrap();
    let middle = other.len() / 2;
    other[middle] ^= 0xff;
    std::fs::create_dir_all(bad_dir.join(&path).parent().unwrap()).unwrap();
    std::fs::write(bad_dir.join(&path), other).unwrap();
    let bad = Server::start(&bad_dir);

    // Nothing listens on the first: the second serves.
    let home = dir.path().join("home-dead");
    let (ok, out, err) = run(kition(&home)
        .env("KITION_NPM_REGISTRY", format!("http://127.0.0.1:9,{}", good.url("")))
        .args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), b"the real one");

    // The first serves other bytes: refused, whatever it is, and the next serves the right ones.
    let home = dir.path().join("home-substitute");
    let (ok, out, err) = run(kition(&home)
        .env("KITION_NPM_REGISTRY", format!("{},{}", bad.url(""), good.url("")))
        .args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), b"the real one");
    assert!(bad.seen.lock().unwrap().iter().any(|path| path.contains("/fake-")), "the substitute was asked first");

    // Only wrong bytes anywhere: refused, naming every registry tried.
    let home = dir.path().join("home-refused");
    let (ok, _, err) = run(kition(&home)
        .env("KITION_NPM_REGISTRY", format!("{},http://127.0.0.1:9", bad.url("")))
        .args(["kit", "install", "fake", "--index", &index]));
    assert!(!ok && err.contains("has the integrity") && err.contains(&bad.url("")) && err.contains("http://127.0.0.1:9/"), "{err}");
    assert!(!home.join("kits/fake").exists() && installed(&home).is_empty());
}

/// A registry serving one file that breaks its first answer off half-way; with `ranges` it takes
/// a `Range` request up where it stopped, without it every later answer is the whole file. It
/// records the `Range` headers it saw.
fn cutting_registry(path: String, bytes: Vec<u8>, ranges: bool, cuts: usize) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        let mut answered = 0;
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            let _ = reader.read_line(&mut line);
            let mut range = None;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                    break;
                }
                if let Some(value) = header.to_ascii_lowercase().strip_prefix("range: bytes=") {
                    range = value.trim().trim_end_matches('-').parse::<usize>().ok();
                    log.lock().unwrap().push(header.trim().to_owned());
                }
            }
            let mut stream = stream;
            if !line.contains(&path) {
                let _ = write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
            answered += 1;
            let (status, from) = match range {
                Some(from) if ranges => ("206 Partial Content", from),
                _ => ("200 OK", 0),
            };
            let body = &bytes[from..];
            let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            if answered <= cuts {
                let _ = stream.write_all(&body[..body.len() / 2]);
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Both);
            } else {
                let _ = stream.write_all(body);
            }
        }
    });
    (format!("http://127.0.0.1:{port}/"), seen)
}

#[test]
fn a_download_cut_short_is_taken_up_where_it_stopped_or_from_the_next_registry() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let program = vec![7u8; 300_000];
    let bytes = kit_archive("fake", "0.1.0", P, "kfake", "kition-fake", &program);
    let index = IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", P, bytes.clone())]).write(&served).display().to_string();
    let path = format!("fake-{}-0.1.0.tgz", kition_cli::home::platform());

    // Cut once, ranges taken: the rest is asked for from where it stopped.
    let (registry, seen) = cutting_registry(path.clone(), bytes.clone(), true, 1);
    let home = dir.path().join("home-range");
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", &registry).args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), program);
    let ranges = seen.lock().unwrap().clone();
    assert_eq!(ranges.len(), 1, "{ranges:?}");
    assert!(ranges[0].to_ascii_lowercase().starts_with("range: bytes=") && !ranges[0].ends_with("=0-"), "taken up past its start: {ranges:?}");

    // Cut once, no ranges: the whole file again.
    let (registry, _) = cutting_registry(path.clone(), bytes.clone(), false, 1);
    let home = dir.path().join("home-whole");
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", &registry).args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), program);

    // Cut every time: the next registry serves.
    let (cutting, _) = cutting_registry(path, bytes, true, usize::MAX);
    let good = Server::start(&served);
    let home = dir.path().join("home-next");
    let (ok, out, err) =
        run(kition(&home).env("KITION_NPM_REGISTRY", format!("{cutting},{}", good.url(""))).args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), program);
}

/// Publishes `index` as the npm package `@kition/kits` at `version` in `dir`, with its
/// `latest` metadata; `claimed`, when given, is the integrity the metadata gives instead.
fn publish_index(dir: &Path, index: &Value, version: &str, claimed: Option<String>) {
    let manifest = json!({ "name": "@kition/kits", "version": version });
    let bytes = archive(&[
        Entry::File("package/package.json", manifest.to_string().as_bytes(), 0o644),
        Entry::File("package/kits-index.json", index.to_string().as_bytes(), 0o644),
    ]);
    support::publish(dir, "@kition/kits", version, &bytes);
    let latest = json!({ "name": "@kition/kits", "version": version, "dist": { "integrity": claimed.unwrap_or_else(|| integrity(&bytes)) } });
    std::fs::create_dir_all(dir.join("@kition/kits")).unwrap();
    std::fs::write(dir.join("@kition/kits/latest"), latest.to_string()).unwrap();
}

#[test]
fn the_index_is_the_npm_package_kits_index_at_its_latest() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let file = index_with_fake(&served);
    let index: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    publish_index(&served, &index, "0.1.7", None);
    let server = Server::start(&served);

    // No KITION_INDEX: the package, from the registries; its kits install from them too.
    let home = dir.path().join("home");
    let (ok, out, err) =
        run(kition(&home).env("KITION_NPM_REGISTRY", format!("http://127.0.0.1:9,{}", server.url(""))).args(["kit", "list", "--json"]));
    assert!(ok, "{err}");
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["read"], true, "{listed}");
    assert_eq!(listed["index"]["location"], format!("npm:@kition/kits@0.1.7 from {}", server.url("")));
    assert_eq!(listed["kits"][0]["name"], "fake");
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "install", "fake"]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert!(server.seen.lock().unwrap().iter().any(|path| path.contains("@kition/kits/latest")), "{:?}", server.seen.lock().unwrap());

    // A package whose bytes are not the ones the metadata gives is refused; the kept copy serves.
    let other = dir.path().join("other");
    std::fs::create_dir_all(&other).unwrap();
    publish_index(&other, &index, "0.1.8", Some(integrity(b"something else")));
    let tampered = Server::start(&other);
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", tampered.url("")).args(["kit", "list", "--json"]));
    assert!(ok, "{err}");
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["stale"].as_str().map(|why| why.contains("has the integrity")), Some(true), "{listed}");
    let fresh = dir.path().join("fresh-home");
    let (ok, out, _) = run(kition(&fresh).env("KITION_NPM_REGISTRY", tampered.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert!(ok && listed["index"]["read"] == false && listed["index"]["error"].as_str().unwrap_or_default().contains(&tampered.url("")), "{listed}");
}

/// The index's package is downloaded in the home's `tmp/`, which is no folder of another's that a link leads to.
#[cfg(unix)]
#[test]
fn the_index_is_not_downloaded_into_a_linked_temporary_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (served, home, shared) = (dir.path().join("served"), dir.path().join("home"), dir.path().join("shared"));
    for folder in [&served, &home, &shared] {
        std::fs::create_dir_all(folder).unwrap();
    }
    let index: Value = serde_json::from_str(&std::fs::read_to_string(index_with_fake(&served)).unwrap()).unwrap();
    publish_index(&served, &index, "0.1.7", None);
    let server = Server::start(&served);
    std::os::unix::fs::symlink(&shared, home.join("tmp")).unwrap();
    let (_, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["read"], false, "{listed}{err}");
    assert!(listed["index"]["error"].as_str().unwrap_or_default().contains("is a link"), "{listed}{err}");
}

/// Listing the kits downloads the index into the home's `tmp/`, and deletes nothing there: not what is a
/// person's, whatever its name, nor work that a kition left, which an install clears.
#[cfg(unix)]
#[test]
fn listing_the_kits_deletes_nothing_in_the_temporary_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (served, home) = (dir.path().join("served"), dir.path().join("home"));
    std::fs::create_dir_all(&served).unwrap();
    let index: Value = serde_json::from_str(&std::fs::read_to_string(index_with_fake(&served)).unwrap()).unwrap();
    publish_index(&served, &index, "0.1.7", None);
    let server = Server::start(&served);
    let (mine, left) = (home.join("tmp/install-kition.backup"), home.join("tmp/add-77-0123456789abcdef"));
    for (folder, file) in [(&mine, "letters.txt"), (&left, ".kition-work")] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join(file), "mine").unwrap();
        let two_days = std::time::Duration::from_secs(48 * 3600);
        std::fs::File::open(folder).unwrap().set_modified(std::time::SystemTime::now() - two_days).unwrap();
    }
    let (_, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["read"], true, "{listed}{err}");
    assert!(mine.join("letters.txt").is_file() && left.join(".kition-work").is_file());
    assert_eq!(std::fs::read_dir(home.join("tmp")).unwrap().count(), 2, "the download is gone");
}

/// An index or a registry may be named with a password or a signature in its address: it is asked with
/// them, and no command says them.
#[test]
fn an_address_is_shown_without_what_is_secret_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let index: Value = serde_json::from_str(&std::fs::read_to_string(index_with_fake(&served)).unwrap()).unwrap();
    publish_index(&served, &index, "0.1.7", None);
    let server = Server::start(&served);
    let at = |port: u16, path: &str| format!("http://me:p4ss@127.0.0.1:{port}/{path}");
    for (index, read, shown) in [
        (Some(at(server.port, "kits-index.json?sig=p4ss")), true, server.url("kits-index.json")),
        (Some(at(server.port, "no-index.json?sig=p4ss")), false, server.url("no-index.json")),
        (Some(at(9, "kits-index.json?sig=p4ss")), false, "http://127.0.0.1:9/kits-index.json".to_owned()),
        (None, true, format!("npm:@kition/kits@0.1.7 from {}", server.url(""))),
    ] {
        let home = tempfile::tempdir().unwrap();
        let said = |args: &[&str]| {
            let mut command = kition(home.path());
            command.args(args).env("KITION_NPM_REGISTRY", at(server.port, "")).env("PATH", "").env("HOME", home.path());
            let (_, out, err) = run(command.envs(index.as_ref().map(|index| ("KITION_INDEX", index))));
            assert!(!format!("{out}{err}").contains("p4ss"), "{args:?}: {out}{err}");
            (out, err)
        };
        let listed: Value = serde_json::from_str(&said(&["kit", "list", "--json"]).0).unwrap();
        assert_eq!((&listed["index"]["location"], &listed["index"]["read"]), (&json!(shown), &json!(read)), "{listed}");
        // Both say what they asked, by an address that is right but for that.
        assert_eq!(said(&["kit", "list"]).1.contains(&shown), !read, "{shown}");
        assert!(read || said(&["doctor"]).0.contains(&shown), "{shown}");
        for args in [&["kit", "info", "fake"][..], &["kit", "install", "fake", "other"], &["kit", "upgrade"], &["doctor", "--json"]] {
            said(args);
        }
        assert_eq!(installed(home.path()).is_empty(), !read, "{shown}");
    }
}

#[test]
fn a_registry_or_mirror_named_by_npms_settings_is_tried_before_the_public_ones() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let index = index_with_fake(&served);
    let server = Server::start(&served);
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("npmrc"), format!("# the person's npm settings\n@kition:registry={}\n", server.url(""))).unwrap();
    let (ok, out, err) = run(kition(&home).env("npm_config_userconfig", home.join("npmrc")).args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    let (ok, out, _) = run(kition(&home).env("npm_config_userconfig", home.join("npmrc")).args(["doctor", "--json", "--index", &index]));
    let doctor: Value = serde_json::from_str(&out).unwrap();
    let line = doctor["checks"].as_array().unwrap().iter().find(|check| check["name"] == "registries").cloned().unwrap_or(Value::Null);
    assert!(ok || !out.is_empty(), "{out}");
    assert_eq!(
        line["detail"].as_str().map(|detail| detail.starts_with(&format!("kits and the index come from {}", server.url("")))),
        Some(true),
        "{line}"
    );
}

/// What npm shows of a package's first publish for several minutes: `latest` is its placeholder
/// `0.0.0-stage`, whose tarball is no package of ours.
fn stage_index(dir: &Path, package: &str) {
    let placeholder = b"not a package of ours";
    support::publish(dir, package, "0.0.0-stage", placeholder);
    let latest = json!({ "name": package, "version": "0.0.0-stage", "description": "Temporary package placeholder for staged publishing", "dist": { "integrity": integrity(placeholder) } });
    std::fs::create_dir_all(dir.join(package)).unwrap();
    std::fs::write(dir.join(package).join("latest"), latest.to_string()).unwrap();
}

#[test]
fn an_index_package_npm_still_shows_as_its_placeholder_is_being_published() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("staged");
    stage_index(&staged, "@kition/kits");
    stage_index(&staged, "@kitionstage/kits");
    let server = Server::start(&staged);
    let message =
        |package: &str| format!("{package} is being published on npm (it shows only npm's placeholder 0.0.0-stage yet); try again in a few minutes");

    // Nothing read before: one line saying so, and the installed kits (none) are shown.
    let home = dir.path().join("home");
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list"]));
    assert!(ok, "{out}{err}");
    assert_eq!(err.trim(), format!("kition: {}; showing the installed kits only", message("@kition/kits")), "{err}");
    let (ok, out, _) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert!(ok && listed["index"]["read"] == false && listed["index"]["error"] == message("@kition/kits"), "{listed}");
    let (ok, _, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "install", "fake"]));
    assert!(!ok && err.lines().next() == Some(format!("kition: {}", message("@kition/kits")).as_str()), "{err}");
    assert!(!err.contains("tar.gz"), "the placeholder is never read as an index: {err}");
    // The same in another scope (a rehearsal on @kitionstage).
    let (ok, out, _) =
        run(kition(&home).env("KITION_NPM_SCOPE", "@kitionstage").env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert!(ok && listed["index"]["error"] == message("@kitionstage/kits"), "{listed}");
    assert!(
        !server.seen.lock().unwrap().iter().any(|path| path.contains(".tgz")),
        "no placeholder tarball is downloaded: {:?}",
        server.seen.lock().unwrap()
    );

    // An index read before serves, and the line says why it is the kept one.
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let file = index_with_fake(&served);
    let index: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    publish_index(&served, &index, "0.1.7", None);
    let good = Server::start(&served);
    let (ok, _, err) = run(kition(&home).env("KITION_NPM_REGISTRY", good.url("")).args(["kit", "list", "--json"]));
    assert!(ok, "{err}");
    let (ok, out, err) = run(kition(&home).env("KITION_NPM_REGISTRY", server.url("")).args(["kit", "list", "--json"]));
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert!(ok && listed["index"]["stale"] == message("@kition/kits") && listed["kits"][0]["name"] == "fake", "{listed}{err}");
}

/// A SOCKS5 proxy on loopback that takes every host to `port`: its address, and the hosts it was asked for.
fn socks_proxy(port: u16) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    // With the `h` the proxy looks names up; `socks5://` sends it the address looked up here.
    let address = format!("socks5h://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let log = Arc::clone(&log);
            std::thread::spawn(move || serve_socks(stream, port, &log));
        }
    });
    (address, asked)
}

fn serve_socks(mut client: TcpStream, port: u16, asked: &Mutex<Vec<String>>) -> Option<()> {
    let mut read = |count: usize| {
        let mut bytes = vec![0u8; count];
        client.read_exact(&mut bytes).ok().map(|()| bytes)
    };
    let methods = read(2)?[1];
    read(methods.into())?;
    client.write_all(&[5, 0]).ok()?;
    let mut read = |count: usize| {
        let mut bytes = vec![0u8; count];
        client.read_exact(&mut bytes).ok().map(|()| bytes)
    };
    let host = match read(4)?[3] {
        3 => {
            let length = read(1)?[0];
            String::from_utf8_lossy(&read(length.into())?).into_owned()
        }
        kind => format!("an address of kind {kind}"),
    };
    read(2)?;
    asked.lock().unwrap().push(host);
    client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).ok()?;
    let mut server = TcpStream::connect(("127.0.0.1", port)).ok()?;
    let (mut from, mut to) = (client.try_clone().ok()?, server.try_clone().ok()?);
    std::thread::spawn(move || std::io::copy(&mut from, &mut to));
    std::io::copy(&mut server, &mut client).ok()?;
    let _ = client.shutdown(std::net::Shutdown::Both);
    Some(())
}

/// What a proxy program gives a person to paste into a terminal often names a SOCKS proxy in
/// `ALL_PROXY` beside the others: downloads go through it, not past it.
#[test]
fn downloads_go_through_a_socks_proxy() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let index = index_with_fake(&served);
    let server = Server::start(&served);
    let port = server.url("").trim_end_matches('/').rsplit(':').next().and_then(|port| port.parse().ok()).unwrap();
    let (proxy, asked) = socks_proxy(port);
    let home = dir.path().join("home");
    let (ok, out, err) = run(kition(&home)
        .env("KITION_NPM_REGISTRY", "http://registry.invalid/")
        .env("ALL_PROXY", &proxy)
        .args(["kit", "install", "fake", "--index", &index]));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    assert_eq!(installed(&home), b"the real one");
    let asked = asked.lock().unwrap();
    assert!(!asked.is_empty() && asked.iter().all(|host| host == "registry.invalid"), "{asked:?}");
}
