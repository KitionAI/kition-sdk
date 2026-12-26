//! `kition` as a person and an agent run it, against a kit index made on the spot: `kit list`
//! with and without the index, through a proxy, and `kition mcp` installing the mock kit
//! (`kition-kit-mock`) when the agent first names a `.mocktext` file, then announcing its tools.
//!
//! The mock kit executable is built with the workspace (`cargo build -p kition-kit-mock`); when
//! it is missing locally, the tests that run it say so and pass. CI requires it.

mod support;

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};
use support::{Entry, IndexBuilder, Server, archive, workspace_binary};

fn kition(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_kition"));
    command.env("KITION_HOME", home);
    support::isolate(&mut command, home);
    command
}

fn run(command: &mut Command) -> (bool, String, String) {
    let output = command.output().unwrap();
    (output.status.success(), String::from_utf8_lossy(&output.stdout).into_owned(), String::from_utf8_lossy(&output.stderr).into_owned())
}

/// An index in `dir` listing the mock kit (`mock`, `.mocktext`) built from the workspace's
/// executable and its kit.json.
fn mock_index(dir: &Path, mock: &Path) -> PathBuf {
    let manifest = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../kition-kit-mock/kit.json")).unwrap();
    let program = std::fs::read(mock).unwrap();
    let exe = format!("package/kition-kit-mock{}", std::env::consts::EXE_SUFFIX);
    let package = support::package_json(&format!("@kition/mock-{}", kition_cli::home::platform()), "0.0.0");
    let bytes = archive(&[
        Entry::File("package/package.json", &package, 0o644),
        Entry::File("package/kit.json", &manifest, 0o644),
        Entry::File(&exe, &program, 0o755),
    ]);
    IndexBuilder::new().kit(dir, "mock", "mocktext", &[("0.0.0", "kition-kit/1", bytes)]).write(dir)
}

#[test]
fn version_and_help() {
    let home = tempfile::tempdir().unwrap();
    let (ok, out, _) = run(kition(home.path()).arg("--version"));
    assert!(ok && out.starts_with(&format!("kition {}", env!("CARGO_PKG_VERSION"))) && out.contains("kition-kit/1"), "{out}");
    let (ok, out, _) = run(kition(home.path()).arg("--help"));
    assert!(ok && out.contains("kition kit install") && out.contains("KITION_HOME"), "{out}");
    let (ok, out, _) = run(kition(home.path()).args(["mcp", "--help"]));
    assert!(ok && out.contains("kition mcp --workspace") && out.contains("--no-install") && out.contains("--unified"), "{out}");
    let (ok, out, _) = run(kition(home.path()).args(["serve", "--help"]));
    assert!(ok && out.contains("kition serve --workspace"), "{out}");
    let (ok, _, err) = run(kition(home.path()).arg("frobnicate"));
    assert!(!ok && err.contains("unknown command frobnicate"), "{err}");
}

/// `kit list` shows the installed kits when the index cannot be read, and reads the index through
/// the proxy the environment names.
#[test]
fn list_works_offline_and_through_a_proxy() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let staged = home.join("kits").join("desk").join("1.0.0");
    std::fs::create_dir_all(&staged).unwrap();
    std::fs::write(staged.join("kit.json"), support::manifest("desk", "1.0.0", "kition-kit/1", "kdesk", "kition-desk").to_string()).unwrap();
    std::fs::write(staged.join(format!("kition-desk{}", std::env::consts::EXE_SUFFIX)), b"x").unwrap();

    let missing = dir.path().join("no-index.json").display().to_string();
    let (ok, out, err) = run(kition(&home).args(["kit", "list", "--json", "--index", &missing]));
    assert!(ok, "{err}");
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["read"], false);
    assert_eq!(listed["kits"][0]["name"], "desk");
    assert_eq!(listed["kits"][0]["inUse"], "1.0.0");
    assert_eq!(listed["kits"][0]["extensions"], json!(["kdesk"]));
    let (ok, out, err) = run(kition(&home).args(["kit", "list", "--index", &missing]));
    assert!(ok && out.contains("desk") && out.contains("1.0.0") && err.contains("installed kits only"), "{out}{err}");

    IndexBuilder::new()
        .kit(
            &served,
            "fake",
            "kfake",
            &[("0.1.0", "kition-kit/1", support::kit_archive("fake", "0.1.0", "kition-kit/1", "kfake", "kition-fake", b"x"))],
        )
        .write(&served);
    let proxy = Server::start(&served);
    let address = format!("http://127.0.0.1:{}", proxy.port);
    let (ok, out, err) = run(kition(&home).env("HTTP_PROXY", &address).env("HTTPS_PROXY", &address).env("NO_PROXY", "").args([
        "kit",
        "list",
        "--json",
        "--index",
        "http://kits.example.invalid/kits-index.json",
    ]));
    assert!(ok, "{err}");
    let listed: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(listed["index"]["read"], true, "{listed}");
    assert_eq!(listed["kits"][1]["name"], "fake");
    assert_eq!(listed["kits"][1]["latest"], "0.1.0");
    assert!(proxy.seen.lock().unwrap().iter().any(|seen| seen.starts_with("kits.example.invalid")), "{:?}", proxy.seen.lock().unwrap());
}

/// `KITION_NPM_SCOPE`: another scope reads only its own packages, named as @kition names its own, so an index
/// of @kition's packages is refused (and not taken from the cache either); a malformed scope is
/// refused before anything is read, naming the variable.
#[test]
fn another_npm_scope_refuses_kitions_packages() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    let index = IndexBuilder::new()
        .kit(
            &served,
            "fake",
            "kfake",
            &[("0.1.0", "kition-kit/1", support::kit_archive("fake", "0.1.0", "kition-kit/1", "kfake", "kition-fake", b"x"))],
        )
        .write(&served)
        .display()
        .to_string();
    let listed = |scope: Option<&str>| {
        let mut command = kition(&home);
        if let Some(scope) = scope {
            command.env("KITION_NPM_SCOPE", scope);
        }
        let (ok, out, err) = run(command.args(["kit", "list", "--json", "--index", &index]));
        assert!(ok, "{err}");
        serde_json::from_str::<Value>(&out).unwrap()["index"].clone()
    };
    assert_eq!(listed(None)["read"], true);
    assert_eq!(listed(Some(""))["read"], true, "an empty variable is @kition");
    let stage = listed(Some("@kitionstage"));
    assert_eq!(stage["read"], false, "{stage}");
    assert!(stage["error"].as_str().unwrap().contains(&format!("not @kitionstage/fake-{}", kition_cli::home::platform())), "{stage}");
    let bad = listed(Some("kitionstage"));
    assert!(bad["error"].as_str().unwrap().contains("KITION_NPM_SCOPE is `kitionstage`, not an npm scope"), "{bad}");
}

/// A stdio MCP client of `kition mcp`.
struct Client {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    lines: mpsc::Receiver<Value>,
    next: u64,
    notifications: Vec<Value>,
}

impl Client {
    fn start(mut command: Command) -> Self {
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
                    let _ = send.send(value);
                }
            }
        });
        Self { child, stdin, lines, next: 0, notifications: Vec::new() }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        writeln!(self.stdin, "{}", json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params })).unwrap();
        loop {
            let message = self.lines.recv_timeout(Duration::from_secs(120)).unwrap_or_else(|_| panic!("{method} timed out"));
            if message.get("id") == Some(&json!(self.next)) {
                return message;
            }
            self.notifications.push(message);
        }
    }

    fn tools(&mut self) -> Vec<String> {
        let listed = self.request("tools/list", json!({}));
        listed["result"]["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap().to_owned()).collect()
    }

    fn call(&mut self, name: &str, arguments: Value) -> Value {
        self.request("tools/call", json!({ "name": name, "arguments": arguments }))["result"].clone()
    }

    fn close(mut self) {
        drop(self.stdin);
        let _ = self.child.wait();
    }
}

fn initialize(client: &mut Client) -> Value {
    let init = client
        .request("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } }));
    writeln!(client.stdin, "{}", json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).unwrap();
    init["result"].clone()
}

/// What `kition agent add --app` writes starts a server, on every system: Cursor's `mcp.json` is
/// written by `kition` itself, so the test starts what an app would start.
#[test]
fn a_registration_for_an_app_starts_a_server() {
    let dir = tempfile::tempdir().unwrap();
    let (home, person, workspace) = (dir.path().join("home"), dir.path().join("Ana Li"), dir.path().join("work space"));
    for folder in [&person, &workspace] {
        std::fs::create_dir_all(folder).unwrap();
    }
    let mut add = kition(&home);
    add.args(["agent", "add", "cursor", "--scope", "user", "--app", "studio"]).env("HOME", &person).env("USERPROFILE", &person);
    let (ok, out, err) = run(&mut add);
    assert!(ok, "{out}{err}");
    let config: Value = serde_json::from_str(&std::fs::read_to_string(person.join(".cursor").join("mcp.json")).unwrap()).unwrap();
    let entry = &config["mcpServers"]["kition"];
    assert_eq!(entry["args"], json!(["mcp", "--app", "studio", "--workspace", "${workspaceFolder}"]));

    let mut command = Command::new(entry["command"].as_str().unwrap());
    command.env("KITION_HOME", &home).env("KITION_INDEX", dir.path().join("no-index.json"));
    for word in entry["args"].as_array().unwrap() {
        command.arg(word.as_str().unwrap().replace("${workspaceFolder}", workspace.to_str().unwrap()));
    }
    let mut client = Client::start(command);
    assert_eq!(initialize(&mut client)["serverInfo"]["name"], "kition-kits");
    client.close();

    for (words, said) in
        [(&["--app"][..], "--app needs a name"), (&["--app", "../x"][..], "--app is lowercase letters and digits"), (&["--app=A"][..], "not A")]
    {
        let output = kition(&home).arg("mcp").args(words).stdin(Stdio::null()).output().unwrap();
        let err = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.code() == Some(2) && err.contains(said), "{words:?}: {err}");
    }
}

/// An app that was registered with a name has used `kition` once it calls a tool: not when it starts
/// the server and lists its tools, and a note that cannot be written costs the call nothing.
#[test]
fn the_time_an_app_calls_a_tool_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let (home, workspace) = (dir.path().join("home"), dir.path().join("workspace"));
    std::fs::create_dir_all(&workspace).unwrap();
    let index = IndexBuilder::new().kit(dir.path(), "fake", "kfake", &[("0.1.0", "kition-kit/1", b"no package".to_vec())]).write(dir.path());
    let started = |words: &[&str]| {
        let mut command = kition(&home);
        command.arg("mcp").args(words).args(["--no-install", "--workspace"]).arg(&workspace).env("KITION_INDEX", &index);
        let mut client = Client::start(command);
        initialize(&mut client);
        client.tools();
        client
    };
    let apps = home.join("apps");
    let ask = |client: &mut Client| client.call("kit_inspect", json!({ "path": "a.kfake" }))["structuredContent"]["error"]["code"].clone();
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;

    let mut unnamed = started(&[]);
    assert_eq!(ask(&mut unnamed), "not-allowed");
    unnamed.close();
    assert!(!apps.exists(), "a server without --app notes nothing");

    for (app, words) in [("studio", &["--app", "studio"][..]), ("alone", &["--app=alone", "--no-relay"][..])] {
        let file = apps.join(format!("{app}.seen"));
        // A call without an id asks for no answer, and is none. In a server of its own, which has ended when
        // the note is looked for: the calls below write one.
        let mut client = started(words);
        let unanswered = json!({ "jsonrpc": "2.0", "method": "tools/call", "params": { "name": "kit_inspect", "arguments": { "path": "a.kfake" } } });
        writeln!(client.stdin, "{unanswered}").unwrap();
        client.close();
        assert!(!file.exists(), "a message that asks for no answer is not use");
        let mut client = started(words);
        assert!(!file.exists(), "starting and listing the tools is not use");
        assert_eq!(ask(&mut client), "not-allowed");
        let note: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!((&note["format"], &note["app"], &note["version"]), (&json!(1), &json!(app), &json!(env!("CARGO_PKG_VERSION"))), "{note}");
        let seen = note["seen"].as_u64().unwrap();
        assert!((since..since + 600_000).contains(&seen), "{note}");
        client.close();
    }

    std::fs::remove_dir_all(&apps).unwrap();
    std::fs::write(&apps, "not a folder").unwrap();
    let mut client = started(&["--app", "studio"]);
    assert_eq!(ask(&mut client), "not-allowed", "answered as ever");
    client.close();
}

#[test]
fn mcp_installs_a_kit_when_the_agent_first_names_its_file() {
    let Some(mock) = workspace_binary("kition-kit-mock") else {
        eprintln!("kition-kit-mock is not built: skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("a.mocktext"), "hello").unwrap();
    std::fs::write(workspace.join("b.unknownext"), "?").unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    mock_index(&served, &mock);
    let server = Server::start(&served);

    let mut command = kition(&home);
    command.args(["mcp", "--workspace"]).arg(&workspace).args(["--index", &server.url("kits-index.json")]).env("KITION_NPM_REGISTRY", server.url(""));
    let mut client = Client::start(command);
    let init = initialize(&mut client);
    assert_eq!(init["capabilities"]["tools"]["listChanged"], true);
    assert!(init["instructions"].as_str().unwrap().contains("Kits installed when you first use a file of theirs"), "{init}");
    assert_eq!(client.tools(), vec!["kit_inspect"], "nothing is installed: only the tool that installs");

    let unknown = client.call("kit_inspect", json!({ "path": "b.unknownext" }));
    assert_eq!(unknown["isError"], true);
    assert_eq!(unknown["structuredContent"]["error"]["code"], "invalid-params");
    assert!(unknown["content"][0]["text"].as_str().unwrap().contains("No Kition kit opens .unknownext files"), "{unknown}");

    let inspected = client.call("kit_inspect", json!({ "path": "a.mocktext" }));
    assert_eq!(inspected["isError"], false, "{inspected}");
    assert!(client.notifications.iter().any(|message| message["method"] == "notifications/tools/list_changed"), "{:?}", client.notifications);
    let tools = client.tools();
    assert!(
        tools.contains(&"mock_inspect".to_owned()) && tools.contains(&"mock_run".to_owned()) && !tools.contains(&"kit_inspect".to_owned()),
        "{tools:?}"
    );
    let checked = client.call("mock_check", json!({ "path": "a.mocktext" }));
    assert_eq!(checked["isError"], false, "{checked}");
    client.close();
    assert!(home.join("kits").join("mock").join("0.0.0").join("kit.json").is_file());

    // The next server starts with the kit installed.
    let mut command = kition(&home);
    command.args(["mcp", "--workspace"]).arg(&workspace).args(["--index", &server.url("kits-index.json")]);
    let mut client = Client::start(command);
    initialize(&mut client);
    assert!(client.tools().contains(&"mock_inspect".to_owned()));
    client.close();
}

#[test]
fn missing_skill_kit() {
    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let index = IndexBuilder::new().write(dir.path());
    for source in [index, dir.path().join("offline.json")] {
        let home = tempfile::tempdir().unwrap();
        // An installed Slide kit offers kit_create, as in the workspace where Doc was missing.
        let staged = home.path().join("kits/slide/1.0.0");
        std::fs::create_dir_all(&staged).unwrap();
        let mut manifest: Value = serde_json::from_str(include_str!("../../kition-kits/tests/fixtures/kits/slide.json")).unwrap();
        manifest["version"] = json!("1.0.0");
        std::fs::write(staged.join("kit.json"), manifest.to_string()).unwrap();
        std::fs::write(staged.join(format!("kition-slide{}", std::env::consts::EXE_SUFFIX)), b"x").unwrap();
        let mut command = kition(home.path());
        command.args(["mcp", "--unified", "--workspace"]).arg(&workspace).arg("--index").arg(source);
        let mut client = Client::start(command);
        initialize(&mut client);
        for (extension, kit) in [("DOCX", "doc"), ("xlsx", "sheet"), ("svg", "vector"), ("html", "html")] {
            let refused = client.call("kit_create", json!({ "path": format!("report.{extension}") }));
            assert_eq!(refused["isError"], true, "{refused}");
            let message = refused["content"][0]["text"].as_str().unwrap();
            assert!(message.contains(&format!("kition kit add /path/to/kition-{kit}")), "{message}");
            assert!(message.contains("kit.json") && message.contains("executable"), "{message}");
        }
        let unknown = client.call("kit_inspect", json!({ "path": "report.unknownext" }));
        assert_eq!(unknown["isError"], true);
        assert!(!unknown["content"][0]["text"].as_str().unwrap().contains("kition kit add"), "{unknown}");
        client.close();
    }
}

#[test]
fn mcp_says_how_to_install_when_it_may_not_and_when_offline() {
    let Some(mock) = workspace_binary("kition-kit-mock") else {
        eprintln!("kition-kit-mock is not built: skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("a.mocktext"), "hello").unwrap();
    let index = mock_index(dir.path(), &mock);

    let mut command = kition(&home);
    command.args(["mcp", "--no-install", "--workspace"]).arg(&workspace).args(["--index"]).arg(&index);
    let mut client = Client::start(command);
    initialize(&mut client);
    let refused = client.call("kit_inspect", json!({ "path": "a.mocktext" }));
    assert_eq!(refused["isError"], true);
    assert_eq!(refused["structuredContent"]["error"]["code"], "not-allowed");
    assert!(refused["content"][0]["text"].as_str().unwrap().contains("kition kit install mock"), "{refused}");
    client.close();
    assert!(!home.join("kits").join("mock").exists());

    // Offline: the index read at startup is kept, and no registry has the package.
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    mock_index(&served, &mock);
    let server = Server::start(&served);
    let url = server.url("kits-index.json");
    std::fs::remove_dir_all(served.join("@kition")).unwrap();
    let mut command = kition(&home);
    command.args(["mcp", "--workspace"]).arg(&workspace).args(["--index", &url]).env("KITION_NPM_REGISTRY", server.url(""));
    let mut client = Client::start(command);
    initialize(&mut client);
    let failed = client.call("kit_inspect", json!({ "path": "a.mocktext" }));
    assert_eq!(failed["isError"], true);
    assert_eq!(failed["structuredContent"]["error"]["code"], "unavailable");
    assert_eq!(failed["structuredContent"]["error"]["retryable"], true);
    assert!(failed["content"][0]["text"].as_str().unwrap().contains("Installing Mock (for .mocktext files) failed"), "{failed}");
    client.close();
    assert!(!home.join("kits").join("mock").exists());
}
