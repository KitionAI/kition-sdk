//! The routes the gateway's editor page uses beyond the kits' API (sdk.gateway.page,
//! sdk.gateway.editor-packages):
//!
//! - `/page/`: the page and its review view, its script and style, `no-cache` with an `ETag`,
//!   the HTML with its content security policy; nothing else is served there;
//! - direct opening: the address `open_url` makes is a signed URL of `/page/` whose fragment holds
//!   a signed bootstrap, traded once for a page session, which reaches the kits' API but not the
//!   gateway's identity or the agents' MCP endpoint; a bootstrap is good once, through its
//!   signature only, until it expires;
//! - `POST /api/v1/gateway/sign`: signed URLs of editor packages and kit files for a page session;
//! - `/kits-ui/`: an editor store's packages, `/api/v1/kits/editors` and its install route;
//! - `PUT /api/v1/kits/files?expected=`: a save over another version than the editor read is
//!   refused as `file_conflict`; a save answers the file's new version, the `ETag` `/kit-files/`
//!   answers;
//! - `/api/v1/kits/kdm-state`: the KDM state an editor keeps for its document, in the workspace's
//!   document data (`.kition/data/<fileId>/`);
//! - `/api/v1/kits/view-state`: the person's view state of a document, in the gateway's data folder
//!   outside the workspace (sdk.ui.view-state).

mod support;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use http::{Request, StatusCode};
use kition_kits::{KitAgent, KitDefinition, KitManager};
use kition_kits_http::editors::{EditorEntry, EditorPackage, EditorStore, Progress};
use serde_json::json;
use support::{HOST, TOKEN, api, call, send, send_as_is, write};

static MOCK: KitDefinition = KitDefinition {
    id: "kit.mock",
    name: "Mock kit",
    extensions: &["mocktext"],
    views: &["mockview"],
    creates: &[("mocktext", "mock.text")],
    base_name: "Untitled Mock kit",
    exports: &[],
    executable: None,
    protocol: Some("kition-kit/1"),
    version: "0.0.0",
    manifest: "{}",
    guide: None,
    checks: None,
    outline: None,
    agent: KitAgent {
        prefix: "mock",
        drafts: true,
        object_model: true,
        batch: true,
        create_size: true,
        noun: "mock document",
        formats: ".mocktext",
        reports: "its text",
        covers: "text edits",
        queries: "`append`",
        command: "text.append",
        use_for: None,
        render: None,
        parts: None,
        on_ranges: false,
        values: &[],
        editor_only: &[],
        export: None,
    },
};

/// A store with one package, `mock@1.2.3`, in a folder; it records install requests.
struct Store {
    root: PathBuf,
    installs: Mutex<Vec<String>>,
}

impl EditorStore for Store {
    fn listing(&self, kits: &[&str]) -> Vec<EditorEntry> {
        kits.iter()
            .map(|id| EditorEntry {
                id: (*id).to_owned(),
                version: Some("1.2.3".into()),
                installed: *id == "kit.mock",
                local: false,
                available: Some(true),
                downloading: (*id != "kit.mock").then_some(Progress { done: 1, total: 2 }),
                failed: None,
            })
            .collect()
    }

    fn package(&self, kit: &str, version: &str) -> Option<EditorPackage> {
        (kit == "mock" && version == "1.2.3").then(|| EditorPackage { root: self.root.clone(), manifest: None, local: false })
    }

    fn install(&self, kit: &str) -> Result<bool, String> {
        if kit == "none" {
            return Err("the kit index lists no editor package".into());
        }
        self.installs.lock().unwrap().push(kit.to_owned());
        Ok(true)
    }
}

struct Fixture {
    app: Router,
    root: PathBuf,
    data: PathBuf,
    store: Arc<Store>,
    _dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    fixture_with(|_| ()).0
}

/// [`fixture`], running `before` on the workspace before the gateway opens it.
fn fixture_with<T>(before: impl FnOnce(&std::path::Path) -> T) -> (Fixture, T) {
    let dir = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let root = base.join("workspace");
    write(&root.join("art/note.mocktext"), b"hello");
    let package = base.join("package");
    write(&package.join("index.html"), b"<!doctype html><title>mock editor</title>");
    write(&package.join("engine/kit_bg.wasm"), b"\0asm");
    write(&base.join("secret.js"), b"secret");
    #[cfg(unix)]
    std::os::unix::fs::symlink(base.join("secret.js"), package.join("link.js")).unwrap();
    let store = Arc::new(Store { root: package, installs: Mutex::default() });
    let before = before(&root);
    let kits = KitManager::new(Some(root.clone()), vec![(&MOCK, None)]);
    let data = base.join("data");
    let app = app_over(kits, Some(store.clone()), &data);
    (Fixture { app, root, data, store, _dir: dir }, before)
}

/// The gateway app over `kits` with a store of editors and its data folder.
fn app_over(kits: KitManager, store: Option<Arc<Store>>, data: &std::path::Path) -> Router {
    kition_kits_http::gateway::app(
        kits,
        kition_kits_http::gateway::gate(TOKEN).unwrap(),
        json!({ "protocol": kition_kits_http::gateway::PROTOCOL }),
        kition_kits_http::gateway::Activity::default(),
        kition_kits_http::gateway::Stores { editors: store.map(|store| store as Arc<dyn EditorStore>), resources: None },
        kition_kits_http::gateway::Served { data: Some(data.to_owned()), ..Default::default() },
    )
}

async fn get(app: &Router, uri: &str, headers: &[(&str, &str)]) -> support::Answer {
    let mut built = Request::builder().method("GET").uri(uri).header("host", HOST);
    for (name, value) in headers {
        built = built.header(*name, *value);
    }
    send_as_is(app, built.body(Body::empty()).unwrap()).await
}

#[tokio::test]
async fn the_page_and_its_review_view_are_served_with_their_policy() {
    let f = fixture();
    for view in ["/page/", "/page/review?path=art/note.mocktext", "/page/index.html"] {
        let page = get(&f.app, view, &[("kition-token", TOKEN)]).await;
        assert_eq!(page.status, StatusCode::OK, "{view}");
        assert_eq!(page.header("content-type"), Some("text/html; charset=utf-8"));
        assert_eq!(page.header("content-security-policy"), Some(kition_kits_http::page::CSP));
        assert_eq!((page.header("cache-control"), page.header("x-content-type-options")), (Some("no-cache"), Some("nosniff")));
        assert_eq!(page.header("referrer-policy"), Some("no-referrer"));
        let etag = page.header("etag").unwrap().to_owned();
        assert_eq!(get(&f.app, view, &[("kition-token", TOKEN), ("if-none-match", &etag)]).await.status, StatusCode::NOT_MODIFIED);
    }
    assert!(kition_kits_http::page::CSP.contains("frame-ancestors 'self'") && kition_kits_http::page::CSP.contains("connect-src 'self'"));
    assert_eq!(get(&f.app, "/page/page.js", &[("kition-token", TOKEN)]).await.header("content-type"), Some("text/javascript; charset=utf-8"));
    assert_eq!(get(&f.app, "/page/page.css", &[("kition-token", TOKEN)]).await.header("content-type"), Some("text/css; charset=utf-8"));
    for missing in ["/page/../Cargo.toml", "/page/src/main.ts", "/page/review/x", "/page/%2e%2e/Cargo.toml"] {
        assert_eq!(get(&f.app, missing, &[("kition-token", TOKEN)]).await.status, StatusCode::NOT_FOUND, "{missing}");
    }
}

/// The path and fragment of an address `open_url` made.
fn parts(address: &str) -> (String, String) {
    let rest = address.strip_prefix(&format!("http://{HOST}")).unwrap();
    let (path, fragment) = rest.split_once('#').unwrap();
    let bootstrap = fragment.strip_prefix("bootstrap=").unwrap();
    (path.to_owned(), kition_http_guard::files::percent_decoded(bootstrap))
}

#[tokio::test]
async fn a_direct_open_trades_its_bootstrap_once_for_a_page_session() {
    let f = fixture();
    let address = kition_kits_http::gateway::open_url(TOKEN, &format!("http://{HOST}/"), Some("art/my note.mocktext"), false).unwrap();
    assert!(!address.contains(TOKEN), "the token is not in the address");
    let (page, bootstrap) = parts(&address);
    assert!(page.starts_with("/_signed/") && page.contains("/page/?path=art/my%20note.mocktext"), "{page}");
    let review = kition_kits_http::gateway::open_url(TOKEN, &format!("http://{HOST}"), Some("a.mocktext"), true).unwrap();
    assert!(review.contains("/page/review?path=a.mocktext#bootstrap="), "{review}");

    // The signed page and its files load without a header.
    let loaded = get(&f.app, &page, &[]).await;
    assert_eq!(loaded.status, StatusCode::OK);
    let scope = &page[..page.find("/page/").unwrap() + "/page/".len()];
    assert_eq!(get(&f.app, &format!("{scope}page.js"), &[]).await.status, StatusCode::OK);
    assert_eq!(get(&f.app, &format!("{scope}review"), &[]).await.status, StatusCode::OK);
    // The page's signature is for the page only.
    assert_eq!(get(&f.app, &scope.replace("/page/", "/kit-files/art/note.mocktext"), &[]).await.status, StatusCode::UNAUTHORIZED);

    // The bootstrap: once, through its signature.
    let traded = get(&f.app, &bootstrap, &[]).await;
    assert_eq!(traded.status, StatusCode::OK, "{}", traded.json);
    assert_eq!(traded.header("cache-control"), Some("no-store"));
    let session = traded.data()["session"].as_str().unwrap().to_owned();
    assert_eq!(session.len(), 64);
    assert_ne!(session, TOKEN);
    let again = get(&f.app, &bootstrap, &[]).await;
    assert_eq!((again.status, again.reason().clone()), (StatusCode::UNAUTHORIZED, json!("bootstrap_spent")));
    let nonce = bootstrap.rsplit('/').next().unwrap();
    assert_eq!(
        get(&f.app, &api(&format!("/gateway/page-session/{nonce}")), &[("kition-token", TOKEN)]).await.status,
        StatusCode::UNAUTHORIZED,
        "the token holder needs no bootstrap"
    );
    let other = kition_kits_http::gateway::open_url("another-token", &format!("http://{HOST}"), None, false).unwrap();
    assert_eq!(get(&f.app, &parts(&other).1, &[]).await.status, StatusCode::UNAUTHORIZED, "signed with another token");

    // The session reaches the kits' API, the files and the bridge; not the identity or MCP.
    let with = [("kition-token", session.as_str())];
    assert_eq!(get(&f.app, &api("/kits"), &with).await.status, StatusCode::OK);
    assert_eq!(get(&f.app, "/kit-files/art/note.mocktext", &with).await.status, StatusCode::OK);
    assert_eq!(get(&f.app, "/page/", &with).await.status, StatusCode::OK);
    assert_eq!(get(&f.app, &api("/gateway"), &with).await.status, StatusCode::UNAUTHORIZED);
    let mcp = Request::builder()
        .method("POST")
        .uri(api("/mcp/kits"))
        .header("host", HOST)
        .header("kition-token", session.as_str())
        .header("content-type", "application/json")
        .body(Body::from(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string()))
        .unwrap();
    assert_eq!(send_as_is(&f.app, mcp).await.status, StatusCode::UNAUTHORIZED);

    // It signs editor packages and kit files for its frames, nothing else.
    let sign = |path: &str| {
        let app = f.app.clone();
        let session = session.clone();
        let body = json!({ "path": path }).to_string();
        async move {
            let request = Request::builder()
                .method("POST")
                .uri(api("/gateway/sign"))
                .header("host", HOST)
                .header("kition-token", session)
                .header("content-type", "application/json")
                .body(Body::from(body))
                .unwrap();
            send_as_is(&app, request).await
        }
    };
    let signed = sign("/kits-ui/mock@1.2.3/").await;
    assert_eq!(signed.status, StatusCode::OK);
    let folder = signed.data()["path"].as_str().unwrap().to_owned();
    assert_eq!(sign("/kits-ui/mock@1.2.3/").await.data()["path"], json!(folder), "the same within its window, for the browser's cache");
    assert_eq!(get(&f.app, &format!("{folder}engine/kit_bg.wasm"), &[]).await.status, StatusCode::OK);
    let lent = sign("/kit-files/art/").await.data()["path"].as_str().unwrap().to_owned();
    assert_eq!(get(&f.app, &format!("{lent}note.mocktext"), &[]).await.status, StatusCode::OK);
    for refused in ["/api/v1/kits", "/page/", "/kits-ui/../api/v1/kits", "/kit-files/%2e%2e/x", "kits-ui/mock@1.2.3/", "/kits-ui/a?x=1"] {
        assert_eq!(sign(refused).await.status, StatusCode::BAD_REQUEST, "{refused}");
    }
}

#[tokio::test]
async fn editor_packages_are_served_from_the_store_and_listed_and_installed_for_pages() {
    let f = fixture();
    let page = get(&f.app, "/kits-ui/mock@1.2.3/", &[("kition-token", TOKEN)]).await;
    assert_eq!((page.status, page.header("content-type")), (StatusCode::OK, Some("text/html; charset=utf-8")));
    assert_eq!(page.header("cache-control"), Some("public, max-age=31536000, immutable"));
    let wasm = get(&f.app, "/kits-ui/mock@1.2.3/engine/kit_bg.wasm", &[("kition-token", TOKEN), ("range", "bytes=1-2")]).await;
    assert_eq!(
        (wasm.status, wasm.header("content-type"), wasm.bytes.as_slice()),
        (StatusCode::PARTIAL_CONTENT, Some("application/wasm"), &b"as"[..])
    );
    for missing in
        ["/kits-ui/mock@1.2.3/link.js", "/kits-ui/mock@1.2.4/index.html", "/kits-ui/mock@1.2.3/%2e%2e/secret.js", "/kits-ui/other@1.2.3/index.html"]
    {
        let answer = get(&f.app, missing, &[("kition-token", TOKEN)]).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{missing}");
        assert!(!String::from_utf8_lossy(&answer.bytes).contains("secret"));
    }
    let post = Request::builder()
        .method("POST")
        .uri("/kits-ui/mock@1.2.3/index.html")
        .header("host", HOST)
        .header("kition-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    assert_eq!(send_as_is(&f.app, post).await.status, StatusCode::METHOD_NOT_ALLOWED);

    let listed = call(&f.app, "GET", &api("/kits/editors"), None).await;
    assert_eq!(listed.data()["editors"]["kit.mock"]["base"], "kits-ui/mock@1.2.3/", "{}", listed.json);
    assert_eq!(listed.data()["editors"]["kit.mock"]["installed"], true);
    let started = call(&f.app, "POST", &api("/kits/editors/install"), Some(json!({ "kit": "kit.mock" }))).await;
    assert_eq!((started.status, started.data()["started"].clone()), (StatusCode::ACCEPTED, json!(true)));
    assert_eq!(f.store.installs.lock().unwrap().as_slice(), ["mock"]);
    assert_eq!(call(&f.app, "POST", &api("/kits/editors/install"), Some(json!({ "kit": "nothing" }))).await.status, StatusCode::NOT_FOUND);
}

/// The bytes a gzip stream holds.
fn unzipped(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(bytes), &mut out).unwrap();
    out
}

#[tokio::test]
async fn an_engine_is_compressed_for_a_browser_that_reads_gzip() {
    let f = fixture();
    let engine: Vec<u8> = (0..400_000_u32).flat_map(|at| (at / 7).to_le_bytes()).collect();
    write(&f.store.root.join("engine/big_bg.wasm"), &engine);
    let at = "/kits-ui/mock@1.2.3/engine/big_bg.wasm";
    let plain = get(&f.app, at, &[("kition-token", TOKEN)]).await;
    assert_eq!((plain.header("content-encoding"), plain.bytes == engine), (None, true));
    assert_eq!(plain.header("vary"), Some("accept-encoding"), "a cache on the way keeps the two apart");

    for reads in ["gzip", "br, GZIP;q=0.5", "gzip, deflate, br, zstd"] {
        let packed = get(&f.app, at, &[("kition-token", TOKEN), ("accept-encoding", reads)]).await;
        assert_eq!((packed.status, packed.header("content-encoding")), (StatusCode::OK, Some("gzip")), "{reads}");
        assert_eq!((packed.header("content-type"), packed.header("content-length")), (Some("application/wasm"), None));
        assert_eq!(packed.header("cache-control"), Some("public, max-age=31536000, immutable"));
        assert_eq!(packed.header("vary"), Some("accept-encoding"));
        assert!(packed.bytes.len() * 2 < engine.len(), "{} of {}", packed.bytes.len(), engine.len());
        assert!(unzipped(&packed.bytes) == engine, "{reads}");
        // Other bytes have another strong validator, and each is known again by its own.
        assert_ne!(packed.header("etag"), plain.header("etag"));
        for tag in [packed.header("etag").unwrap(), plain.header("etag").unwrap()] {
            let known = get(&f.app, at, &[("kition-token", TOKEN), ("accept-encoding", reads), ("if-none-match", tag)]).await;
            assert_eq!((known.status, known.header("etag")), (StatusCode::NOT_MODIFIED, Some(tag)));
        }
    }
}

#[tokio::test]
async fn what_gzip_does_not_help_goes_as_it_is() {
    let f = fixture();
    let bytes = vec![7_u8; 100_000];
    for file in ["engine/big_bg.wasm", "assets/photo.png", "assets/face.woff2"] {
        write(&f.store.root.join(file), &bytes);
    }
    for (file, header, value) in [
        ("engine/big_bg.wasm", "accept-encoding", "gzip;q=0, br"),
        ("engine/big_bg.wasm", "accept-encoding", "identity"),
        ("assets/photo.png", "accept-encoding", "gzip"),
        ("assets/face.woff2", "accept-encoding", "gzip"),
        ("engine/kit_bg.wasm", "accept-encoding", "gzip"),
    ] {
        let answer = get(&f.app, &format!("/kits-ui/mock@1.2.3/{file}"), &[("kition-token", TOKEN), (header, value)]).await;
        assert_eq!((answer.status, answer.header("content-encoding")), (StatusCode::OK, None), "{file} {value}");
        assert_eq!(answer.header("content-length"), Some(answer.bytes.len().to_string().as_str()), "{file} {value}");
    }
    // A range is of the file's own bytes.
    let range = [("kition-token", TOKEN), ("accept-encoding", "gzip"), ("range", "bytes=0-9")];
    let part = get(&f.app, "/kits-ui/mock@1.2.3/engine/big_bg.wasm", &range).await;
    assert_eq!((part.status, part.header("content-encoding"), part.bytes.len()), (StatusCode::PARTIAL_CONTENT, None, 10));
}

#[tokio::test]
async fn the_kits_list_what_each_edits_and_what_it_only_views() {
    let f = fixture();
    let listed = call(&f.app, "GET", &api("/kits"), None).await;
    let kit = &listed.data()["kits"][0];
    assert_eq!(
        (kit["id"].clone(), kit["extensions"].clone(), kit["views"].clone()),
        (json!("kit.mock"), json!(["mocktext"]), json!(["mockview"])),
        "{}",
        listed.json
    );
}

#[tokio::test]
async fn a_save_over_another_version_is_refused_and_a_save_answers_the_new_one() {
    let f = fixture();
    let stamp = |app: Router| async move {
        let request = Request::builder().method("HEAD").uri("/kit-files/art/note.mocktext").body(Body::empty()).unwrap();
        send(&app, request).await.header("etag").unwrap().to_owned()
    };
    let read = stamp(f.app.clone()).await;
    let put = |expected: &str| {
        let uri = api(&format!("/kits/files?path=art/note.mocktext&document=art/note.mocktext&expected={}", expected.replace('"', "%22")));
        let app = f.app.clone();
        async move { send(&app, Request::builder().method("PUT").uri(uri).body(Body::from("mine")).unwrap()).await }
    };
    // Something else wrote the file after the editor read it.
    std::thread::sleep(std::time::Duration::from_millis(5));
    std::fs::write(f.root.join("art/note.mocktext"), b"the agent's").unwrap();
    let refused = put(&read).await;
    assert_eq!((refused.status, refused.reason().clone()), (StatusCode::CONFLICT, json!("file_conflict")));
    assert_eq!(std::fs::read(f.root.join("art/note.mocktext")).unwrap(), b"the agent's", "nothing overwritten");
    let now = stamp(f.app.clone()).await;
    let saved = put(&now).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.json);
    assert_eq!(std::fs::read(f.root.join("art/note.mocktext")).unwrap(), b"mine");
    assert_eq!(saved.data()["version"], json!(stamp(f.app.clone()).await), "the save answers the version it made");
}

#[tokio::test]
async fn an_editor_keeps_its_kdm_state_beside_its_document() {
    let f = fixture();
    let mut body = 3u64.to_le_bytes().to_vec();
    body.extend_from_slice(b"snpblobs");
    let put_as = |uri: String, body: Vec<u8>, version: Option<&'static str>| {
        let app = f.app.clone();
        async move {
            let mut request = Request::builder().method("PUT").uri(uri).header("kition-file-stamp", "\"5-1\"");
            if let Some(version) = version {
                request = request.header("kition-kdm-state-version", version);
            }
            send(&app, request.body(Body::from(body)).unwrap()).await
        }
    };
    let put = |uri: String, body: Vec<u8>| put_as(uri, body, Some("AQI="));
    assert_eq!(
        call(&f.app, "GET", &api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), None).await.status,
        StatusCode::NO_CONTENT,
        "none kept: no failure"
    );
    assert_eq!(put(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), body.clone()).await.status, StatusCode::OK);
    let read = call(&f.app, "GET", &api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), None).await;
    assert_eq!((read.status, read.bytes.as_slice(), read.header("kition-file-stamp")), (StatusCode::OK, body.as_slice(), Some("\"5-1\"")));
    let store = kition_document_store::DocumentStore::new(&f.root);
    let file_id = store.file_id("art/note.mocktext").unwrap().expect("the file has an id");
    let entry = store.read_entry(&file_id).unwrap().expect("kept in the workspace's document data");
    assert_eq!((entry.snapshot.as_slice(), entry.version.as_str()), (&b"snp"[..], "AQI="));
    assert!(!f.root.join(".kition/replicas").exists(), "not in the store it replaced");
    assert_eq!(
        call(&f.app, "GET", &api("/kits/kdm-state?path=art/note.mocktext&kit=kit.other"), None).await.status,
        StatusCode::NO_CONTENT,
        "another kit's is not this one's"
    );
    assert_eq!(put(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.other"), body.clone()).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(put(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), 99u64.to_le_bytes().to_vec()).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        put_as(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), body.clone(), None).await.status,
        StatusCode::BAD_REQUEST,
        "a write names its version"
    );
    for outside in ["../x.mocktext", ".kition/data/x.mocktext", "/etc/passwd"] {
        assert_eq!(put(api(&format!("/kits/kdm-state?path={outside}&kit=kit.mock")), body.clone()).await.status, StatusCode::FORBIDDEN, "{outside}");
    }

    // A KDM state that does not read is an error, not "none": the kit must not write over it.
    let meta = f.root.join(".kition/data").join(&file_id).join("meta.json");
    std::fs::write(&meta, b"{ torn").unwrap();
    let damaged = call(&f.app, "GET", &api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), None).await;
    assert_eq!((damaged.status, damaged.reason()), (StatusCode::INTERNAL_SERVER_ERROR, &json!("unreadable")), "{}", damaged.json);
    let refused = put(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"), body.clone()).await;
    assert_eq!(refused.status, StatusCode::INTERNAL_SERVER_ERROR, "{}", refused.json);
    assert_eq!(std::fs::read(&meta).unwrap(), b"{ torn", "left as it is");
}

/// The comments part travels with the KDM state, at the end of the body (`Kition-Comments-Length`),
/// and is kept as `comments.json` in the same commit; a write without it deletes it, and a part that
/// does not read is refused.
#[tokio::test]
async fn the_comments_part_is_kept_with_the_kdm_state() {
    let f = fixture();
    let comments = json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
        { "id": "thread:t1", "anchor": { "page": "p1" }, "resolved": false, "comments": [{ "id": "comment:c1", "author": "u1", "body": "Why?" }] }
    ] })
    .to_string()
    .into_bytes();
    let uri = api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock");
    let put = |body: Vec<u8>, length: Option<usize>| {
        let (app, uri) = (f.app.clone(), uri.clone());
        async move {
            let mut request =
                Request::builder().method("PUT").uri(uri).header("kition-file-stamp", "\"5-1\"").header("kition-kdm-state-version", "AQI=");
            if let Some(length) = length {
                request = request.header("kition-comments-length", length.to_string());
            }
            send(&app, request.body(Body::from(body)).unwrap()).await
        }
    };
    let mut body = 3u64.to_le_bytes().to_vec();
    body.extend_from_slice(b"snpblobs");
    body.extend_from_slice(&comments);
    assert_eq!(put(body.clone(), Some(comments.len())).await.status, StatusCode::OK);
    let read = call(&f.app, "GET", &uri, None).await;
    assert_eq!((read.status, read.bytes.as_slice()), (StatusCode::OK, body.as_slice()));
    assert_eq!(read.header("kition-comments-length"), Some(comments.len().to_string().as_str()));
    let store = kition_document_store::DocumentStore::new(&f.root);
    let file_id = store.file_id("art/note.mocktext").unwrap().expect("the file has an id");
    let entry = store.read_entry(&file_id).unwrap().expect("kept");
    assert_eq!((entry.blobs.as_deref(), entry.comments.as_deref()), (Some(&b"blobs"[..]), Some(comments.as_slice())));
    assert_eq!(put(body.clone(), Some(body.len() + 1)).await.status, StatusCode::BAD_REQUEST, "a length past the body");
    let mut torn = 3u64.to_le_bytes().to_vec();
    torn.extend_from_slice(b"snp{}");
    assert_eq!(put(torn, Some(2)).await.status, StatusCode::BAD_REQUEST, "a part that does not read");
    let mut plain = 3u64.to_le_bytes().to_vec();
    plain.extend_from_slice(b"snpblobs");
    assert_eq!(put(plain.clone(), None).await.status, StatusCode::OK);
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments.as_deref(), Some(comments.as_slice()), "kept by a write without one");
    assert_eq!(put(plain, Some(0)).await.status, StatusCode::OK);
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments, None, "deleted by a write whose part is empty");
    // Another kit reads the comments part alone, for its file.
    assert_eq!(put(body, Some(comments.len())).await.status, StatusCode::OK);
    let entry = store.read_entry(&file_id).unwrap().expect("kept");
    let other = json!({ "fileId": file_id, "kit": "kit.other", "path": "art/note.mocktext", "fileStamp": "\"5-1\"" });
    let write = kition_document_store::Write {
        meta: &other,
        snapshot: &entry.snapshot,
        version: &entry.version,
        blobs: entry.blobs.as_deref(),
        comments: entry.comments.as_deref(),
    };
    store
        .write_entry(
            kition_document_store::Access::Writer,
            &file_id,
            kition_document_store::Save { write, checkpoint: None, expected: None, file: None },
        )
        .unwrap();
    let alone = call(&f.app, "GET", &uri, None).await;
    assert_eq!((alone.status, alone.header("kition-kdm-state")), (StatusCode::OK, Some("none")));
    let mut expected = 0u64.to_le_bytes().to_vec();
    expected.extend_from_slice(&comments);
    assert_eq!(alone.bytes, expected);
}

/// Two editors of one file (document-data standard D7): a read answers the data's version (the
/// store's commit generation), a write names the version it read, and a write over data committed
/// since by anyone is refused (`409`, `conflict`), so it never replaces comments it did not read;
/// read again, it writes. Two editors that read the same data and commit different comments over
/// the same KDM version still get different data versions, and a commit by another writer of the
/// store (a headless save keeps the comments over the stored KDM state and its version) moves the
/// data version on too.
#[tokio::test]
async fn the_later_of_two_editors_is_refused_over_data_it_did_not_read() {
    let f = fixture();
    let uri = api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock");
    let part = |body: &str| {
        json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
            { "id": "thread:t1", "anchor": { "page": "p1" }, "resolved": false, "comments": [{ "id": "comment:c1", "author": "u1", "body": body }] }
        ] })
        .to_string()
        .into_bytes()
    };
    let put = |version: &'static str, expected: Option<String>, comments: Vec<u8>| {
        let (app, uri) = (f.app.clone(), uri.clone());
        async move {
            let mut body = 3u64.to_le_bytes().to_vec();
            body.extend_from_slice(b"snp");
            body.extend_from_slice(&comments);
            let mut request = Request::builder()
                .method("PUT")
                .uri(uri)
                .header("kition-file-stamp", "\"5-1\"")
                .header("kition-kdm-state-version", version)
                .header("kition-comments-length", comments.len().to_string());
            if let Some(expected) = expected {
                request = request.header("kition-expected-data-version", expected);
            }
            send(&app, request.body(Body::from(body)).unwrap()).await
        }
    };
    let none = || Some("none".to_owned());
    let first = call(&f.app, "GET", &uri, None).await;
    assert_eq!((first.status, first.header("kition-data-version")), (StatusCode::NO_CONTENT, None), "nothing stored yet");
    // Both editors read nothing; the first to write commits, and its answer is the data's version.
    let committed = put("AQ==", none(), part("A")).await;
    assert_eq!(committed.status, StatusCode::OK, "{}", committed.json);
    let version_a = committed.data()["version"].as_str().expect("the new data version").to_owned();
    let read = call(&f.app, "GET", &uri, None).await;
    assert_eq!(read.header("kition-data-version"), Some(version_a.as_str()), "a read answers the data's version");
    let refused = put("AQ==", none(), part("B")).await;
    assert_eq!((refused.status, refused.reason()), (StatusCode::CONFLICT, &json!("conflict")), "{}", refused.json);
    assert_eq!(refused.json["data"]["version"], json!(version_a), "{}", refused.json);
    let store = kition_document_store::DocumentStore::new(&f.root);
    let file_id = store.file_id("art/note.mocktext").unwrap().expect("the file has an id");
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments, Some(part("A")), "the first editor's comments stay");

    // Two editors read version A; each commits other comments over the same KDM version and
    // snapshot. The first commits; the second is refused although its KDM version is the same.
    let both = put("Ag==", Some(version_a.clone()), part("A and B")).await;
    assert_eq!(both.status, StatusCode::OK, "{}", both.json);
    let version_b = both.data()["version"].as_str().expect("the new data version").to_owned();
    assert_ne!(version_b, version_a);
    let same_kdm_version = put("Ag==", Some(version_a.clone()), part("A and C")).await;
    assert_eq!((same_kdm_version.status, same_kdm_version.reason()), (StatusCode::CONFLICT, &json!("conflict")), "{}", same_kdm_version.json);
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments, Some(part("A and B")));

    // Another writer of the store commits only the comments, keeping the KDM state and its version
    // (as a headless save does): the editor holding version B is refused, not taken over it.
    let entry = store.read_entry(&file_id).unwrap().expect("kept");
    let comments = part("headless");
    let write = kition_document_store::Write {
        meta: &entry.meta,
        snapshot: &entry.snapshot,
        version: &entry.version,
        blobs: entry.blobs.as_deref(),
        comments: Some(&comments),
    };
    let save = kition_document_store::Save { write, checkpoint: None, expected: Some(entry.generation), file: None };
    store.write_entry(kition_document_store::Access::Writer, &file_id, save).unwrap();
    let stale = put("Ag==", Some(version_b.clone()), part("over headless")).await;
    assert_eq!((stale.status, stale.reason()), (StatusCode::CONFLICT, &json!("conflict")), "{}", stale.json);
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments, Some(part("headless")), "the headless commit stays");
    assert_eq!(put("Aw==", Some("not a version".to_owned()), part("x")).await.status, StatusCode::CONFLICT, "a version never answered");
    // An external caller that names no version writes whatever is stored.
    assert_eq!(put("Aw==", None, part("external")).await.status, StatusCode::OK);
    assert_eq!(store.read_entry(&file_id).unwrap().expect("kept").comments, Some(part("external")));
}

/// A stored KDM state that does not read while its comments part does (document-data D5, D19):
/// the read answers the comments part alone, marked `Kition-Kdm-State: unreadable`, so the kit
/// reconciles the comments into the file and holds its writes; nothing is written over it.
#[tokio::test]
async fn an_unreadable_state_still_answers_its_comments_part() {
    let f = fixture();
    let uri = api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock");
    let comments = json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
        { "id": "thread:t1", "anchor": { "page": "p1" }, "resolved": false, "comments": [{ "id": "comment:c1", "author": "u1", "body": "Kept?" }] }
    ] })
    .to_string()
    .into_bytes();
    let mut body = 3u64.to_le_bytes().to_vec();
    body.extend_from_slice(b"snpblobs");
    body.extend_from_slice(&comments);
    let request = Request::builder()
        .method("PUT")
        .uri(uri.clone())
        .header("kition-file-stamp", "\"5-1\"")
        .header("kition-kdm-state-version", "AQI=")
        .header("kition-comments-length", comments.len().to_string())
        .body(Body::from(body.clone()))
        .unwrap();
    assert_eq!(send(&f.app, request).await.status, StatusCode::OK);
    let store = kition_document_store::DocumentStore::new(&f.root);
    let file_id = store.file_id("art/note.mocktext").unwrap().expect("the file has an id");
    let folder = f.root.join(".kition/data").join(&file_id);
    // The state's blob is gone: the state does not read, its comments part does.
    std::fs::remove_dir_all(folder.join("blobs")).unwrap();
    assert!(store.read_entry(&file_id).is_err());
    let read = call(&f.app, "GET", &uri, None).await;
    assert_eq!((read.status, read.header("kition-kdm-state")), (StatusCode::OK, Some("unreadable")), "{}", read.json);
    let mut expected = 0u64.to_le_bytes().to_vec();
    expected.extend_from_slice(&comments);
    assert_eq!(read.bytes, expected, "the comments part alone");
    assert_eq!(read.header("kition-comments-length"), Some(comments.len().to_string().as_str()));
    // Nothing is written over it.
    let state = std::fs::read(folder.join("state.bin")).unwrap();
    let request = Request::builder()
        .method("PUT")
        .uri(uri.clone())
        .header("kition-file-stamp", "\"5-1\"")
        .header("kition-kdm-state-version", "AQI=")
        .body(Body::from(body))
        .unwrap();
    assert_ne!(send(&f.app, request).await.status, StatusCode::OK);
    assert_eq!(std::fs::read(folder.join("state.bin")).unwrap(), state);
    assert_eq!(store.read_comments(&file_id).unwrap(), Some(comments));
}

/// A failure reading the stored snapshot that is not damage (here `state.bin` is a folder, so the
/// read fails with an I/O error) still answers the comments part that reads without it, marked
/// `unreadable` (document-data D5, D19), and nothing is written over the state.
#[tokio::test]
async fn an_io_error_reading_the_state_still_answers_its_comments_part() {
    let f = fixture();
    let uri = api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock");
    let comments = json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
        { "id": "thread:t1", "anchor": { "page": "p1" }, "resolved": false, "comments": [{ "id": "comment:c1", "author": "u1", "body": "Kept?" }] }
    ] })
    .to_string()
    .into_bytes();
    let mut body = 3u64.to_le_bytes().to_vec();
    body.extend_from_slice(b"snpblobs");
    body.extend_from_slice(&comments);
    let put = |length: Option<usize>| {
        let mut request =
            Request::builder().method("PUT").uri(uri.clone()).header("kition-file-stamp", "\"5-1\"").header("kition-kdm-state-version", "AQI=");
        if let Some(length) = length {
            request = request.header("kition-comments-length", length.to_string());
        }
        request.body(Body::from(body.clone())).unwrap()
    };
    assert_eq!(send(&f.app, put(Some(comments.len()))).await.status, StatusCode::OK);
    let store = kition_document_store::DocumentStore::new(&f.root);
    let file_id = store.file_id("art/note.mocktext").unwrap().expect("the file has an id");
    let folder = f.root.join(".kition/data").join(&file_id);
    std::fs::remove_file(folder.join("state.bin")).unwrap();
    std::fs::create_dir(folder.join("state.bin")).unwrap();
    let error = store.read_entry(&file_id).expect_err("the state does not read");
    assert!(!kition_document_store::is_damaged(&error), "an I/O error, not damage: {error}");
    let read = call(&f.app, "GET", &uri, None).await;
    assert_eq!((read.status, read.header("kition-kdm-state")), (StatusCode::OK, Some("unreadable")), "{}", read.json);
    let mut expected = 0u64.to_le_bytes().to_vec();
    expected.extend_from_slice(&comments);
    assert_eq!(read.bytes, expected, "the comments part alone");
    assert_ne!(send(&f.app, put(None)).await.status, StatusCode::OK, "a write keeping the part does not write over what does not read");
    assert!(folder.join("state.bin").is_dir());
}

/// Many editors that read one data version write at once, each over the same KDM version, beside a
/// headless-style writer with its own store of the workspace (made apart, not a clone of the
/// server's): exactly one commits over that version and every other write is refused as a conflict
/// naming what is stored now.
#[tokio::test]
async fn concurrent_writers_over_one_data_version_commit_once() {
    let f = fixture();
    let uri = api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock");
    let part = |body: &str| {
        json!({ "format": "kition-comments/1", "role": "home", "file": { "sha256": "a".repeat(64) }, "threads": [
            { "id": "thread:t1", "anchor": { "page": "p1" }, "resolved": false, "comments": [{ "id": "comment:c1", "author": "u1", "body": body }] }
        ] })
        .to_string()
        .into_bytes()
    };
    let put = |expected: Option<String>, comments: Vec<u8>| {
        let (app, uri) = (f.app.clone(), uri.clone());
        async move {
            let mut body = 3u64.to_le_bytes().to_vec();
            body.extend_from_slice(b"snp");
            body.extend_from_slice(&comments);
            let mut request = Request::builder()
                .method("PUT")
                .uri(uri)
                .header("kition-file-stamp", "\"5-1\"")
                .header("kition-kdm-state-version", "AQ==")
                .header("kition-comments-length", comments.len().to_string());
            if let Some(expected) = expected {
                request = request.header("kition-expected-data-version", expected);
            }
            send(&app, request.body(Body::from(body)).unwrap()).await
        }
    };
    let first = put(Some("none".to_owned()), part("first")).await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.json);
    let read = first.data()["version"].as_str().expect("the data version").to_owned();
    let generation: kition_document_store::Generation = read.parse().unwrap();
    let file_id = kition_document_store::DocumentStore::new(&f.root).file_id("art/note.mocktext").unwrap().expect("an id");
    let root = f.root.join("art").join("..");
    let headless = {
        let file_id = file_id.clone();
        tokio::task::spawn_blocking(move || {
            let store = kition_document_store::DocumentStore::new(root);
            let entry = store.read_entry(&file_id).unwrap().expect("kept");
            let comments = part("headless");
            let write = kition_document_store::Write {
                meta: &entry.meta,
                snapshot: &entry.snapshot,
                version: &entry.version,
                blobs: entry.blobs.as_deref(),
                comments: Some(&comments),
            };
            store
                .write_entry(
                    kition_document_store::Access::Writer,
                    &file_id,
                    kition_document_store::Save { write, checkpoint: None, expected: Some(generation), file: None },
                )
                .map(|saved| saved.written.generation)
        })
    };
    let pages: Vec<_> = (0..8).map(|n| tokio::spawn(put(Some(read.clone()), part(&format!("page {n}"))))).collect();
    let mut committed = Vec::new();
    let mut refused = Vec::new();
    for page in pages {
        let answer = page.await.unwrap();
        match answer.status {
            StatusCode::OK => committed.push(answer.data()["version"].as_str().expect("a version").to_owned()),
            StatusCode::CONFLICT => {
                assert_eq!(answer.reason(), &json!("conflict"), "{}", answer.json);
                refused.push(answer.json["data"]["version"].as_str().expect("the stored version").to_owned());
            }
            other => panic!("neither a commit nor a conflict: {other} {}", answer.json),
        }
    }
    match headless.await.unwrap() {
        Ok(generation) => committed.push(generation.to_string()),
        Err(error) => refused.push(kition_document_store::conflict_of(&error).unwrap_or_else(|| panic!("not a conflict: {error}")).to_string()),
    }
    assert_eq!(committed.len(), 1, "one commit over one version: {committed:?}");
    assert_eq!(refused.len(), 8);
    let now = kition_document_store::DocumentStore::new(&f.root).generation(&file_id).unwrap().to_string();
    assert_eq!(committed[0], now);
    assert!(refused.iter().all(|version| *version == now), "{refused:?} {now}");
}

/// While another Kition holds the store's writer lock, the gateway reads the KDM states and keeps
/// none: a write is refused as `read-only`, so the kit tells the person.
#[tokio::test]
async fn the_gateway_keeps_no_kdm_state_while_another_kition_writes_the_store() {
    let (f, other) = fixture_with(kition_document_store::StoreLock::open);
    assert!(other.is_writer());
    let mut body = 1u64.to_le_bytes().to_vec();
    body.push(b's');
    let request = Request::builder()
        .method("PUT")
        .uri(api("/kits/kdm-state?path=art/note.mocktext&kit=kit.mock"))
        .header("kition-kdm-state-version", "AQ==")
        .body(Body::from(body))
        .unwrap();
    let refused = send(&f.app, request).await;
    assert_eq!((refused.status, refused.reason()), (StatusCode::CONFLICT, &json!("read-only")), "{}", refused.json);
    drop(other);
}

/// A view state body: the JSON's length (8 bytes, little-endian), the JSON, the bytes.
fn view_state(json: &[u8], bytes: &[u8]) -> Vec<u8> {
    let mut body = (json.len() as u64).to_le_bytes().to_vec();
    body.extend_from_slice(json);
    body.extend_from_slice(bytes);
    body
}

/// Every file under `dir`, with its bytes.
fn files_under(dir: &std::path::Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(files_under(&path));
        } else {
            out.push((path.clone(), std::fs::read(&path).unwrap()));
        }
    }
    out
}

#[tokio::test]
async fn an_editor_keeps_the_view_state_outside_the_workspace() {
    let f = fixture();
    let uri = api("/kits/view-state?path=art/note.mocktext&kit=kit.mock");
    let send_body = |method: &'static str, uri: String, body: Vec<u8>| {
        let app = f.app.clone();
        async move { send(&app, Request::builder().method(method).uri(uri).body(Body::from(body)).unwrap()).await }
    };
    assert_eq!(call(&f.app, "GET", &uri, None).await.status, StatusCode::NO_CONTENT, "none kept: no failure");

    // A round trip: JSON and bytes come back as written; the last write wins.
    let first = view_state(br#"{"v":1,"zoom":2}"#, b"\x01\x02\x03");
    assert_eq!(send_body("PUT", uri.clone(), first).await.status, StatusCode::OK);
    let second = view_state(br#"{"v":1,"zoom":3,"marker":"VIEWSTATE-MARKER"}"#, b"VIEWBYTES-MARKER");
    assert_eq!(send_body("PUT", uri.clone(), second.clone()).await.status, StatusCode::OK);
    let read = call(&f.app, "GET", &uri, None).await;
    assert_eq!((read.status, read.bytes.as_slice()), (StatusCode::OK, second.as_slice()));

    // Kept in the gateway's data folder, never in the workspace (nor its KDM state store).
    assert!(f.data.join("view-state").is_dir(), "in the gateway's data folder");
    for (path, bytes) in files_under(&f.root) {
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("VIEWSTATE-MARKER") && !text.contains("VIEWBYTES-MARKER"), "view state in the workspace: {}", path.display());
    }
    assert_eq!(std::fs::read(f.root.join("art/note.mocktext")).unwrap(), b"hello", "the document is untouched");

    // Another kit's is not this one's, and a kit that does not edit the file keeps none.
    assert_eq!(call(&f.app, "GET", &api("/kits/view-state?path=art/note.mocktext&kit=kit.other"), None).await.status, StatusCode::NO_CONTENT);
    assert_eq!(
        send_body("PUT", api("/kits/view-state?path=art/note.mocktext&kit=kit.other"), view_state(b"{}", b"")).await.status,
        StatusCode::BAD_REQUEST
    );

    // Malformed bodies: a length past the end, JSON that is not an object.
    assert_eq!(send_body("PUT", uri.clone(), 99u64.to_le_bytes().to_vec()).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(send_body("PUT", uri.clone(), view_state(b"[1,2]", b"")).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(send_body("PUT", uri.clone(), view_state(b"{nope", b"")).await.status, StatusCode::BAD_REQUEST);

    // The limits: 256 KB of JSON, 16 MB of bytes; over either is refused as too-large, and nothing changes.
    let padding = "x".repeat(kition_kits_http::VIEW_STATE_JSON_LIMIT);
    let big = send_body("PUT", uri.clone(), view_state(format!(r#"{{"p":"{padding}"}}"#).as_bytes(), b"")).await;
    assert_eq!((big.status, big.reason()), (StatusCode::PAYLOAD_TOO_LARGE, &json!("too-large")), "{}", big.json);
    let at_limit = format!(r#"{{"p":"{}"}}"#, "x".repeat(kition_kits_http::VIEW_STATE_JSON_LIMIT - 8));
    assert_eq!(at_limit.len(), kition_kits_http::VIEW_STATE_JSON_LIMIT);
    assert_eq!(send_body("PUT", uri.clone(), view_state(at_limit.as_bytes(), b"")).await.status, StatusCode::OK, "at the limit is kept");
    let heavy = send_body("PUT", uri.clone(), view_state(b"{}", &vec![7u8; kition_kits_http::VIEW_STATE_BYTES_LIMIT + 1])).await;
    assert_eq!((heavy.status, heavy.reason()), (StatusCode::PAYLOAD_TOO_LARGE, &json!("too-large")), "{}", heavy.json);
    assert_eq!(
        send_body("PUT", uri.clone(), view_state(b"{}", &vec![7u8; kition_kits_http::VIEW_STATE_BYTES_LIMIT])).await.status,
        StatusCode::OK,
        "at the limit is kept"
    );
    assert_eq!(send_body("PUT", uri.clone(), second.clone()).await.status, StatusCode::OK);

    // Paths are confined like every other route's.
    for outside in ["../x.mocktext", ".kition/data/x.mocktext", "/etc/passwd"] {
        let uri = api(&format!("/kits/view-state?path={outside}&kit=kit.mock"));
        assert_eq!(send_body("PUT", uri.clone(), view_state(b"{}", b"")).await.status, StatusCode::FORBIDDEN, "{outside}");
        assert_eq!(call(&f.app, "GET", &uri, None).await.status, StatusCode::FORBIDDEN, "{outside}");
        assert_eq!(call(&f.app, "DELETE", &uri, None).await.status, StatusCode::FORBIDDEN, "{outside}");
    }

    // A damaged entry reads as none.
    let kept: Vec<PathBuf> = files_under(&f.data.join("view-state")).into_iter().map(|(path, _)| path).collect();
    assert_eq!(kept.len(), 1, "{kept:?}");
    let original = std::fs::read(&kept[0]).unwrap();
    std::fs::write(&kept[0], &original[..original.len() / 2]).unwrap();
    assert_eq!(call(&f.app, "GET", &uri, None).await.status, StatusCode::NO_CONTENT, "a truncated entry");
    std::fs::write(&kept[0], b"garbage").unwrap();
    assert_eq!(call(&f.app, "GET", &uri, None).await.status, StatusCode::NO_CONTENT, "a garbled entry");

    // Delete: forgets it; deleting none is no failure.
    assert_eq!(send_body("PUT", uri.clone(), second).await.status, StatusCode::OK);
    assert_eq!(call(&f.app, "DELETE", &uri, None).await.status, StatusCode::OK);
    assert_eq!(call(&f.app, "GET", &uri, None).await.status, StatusCode::NO_CONTENT);
    assert_eq!(call(&f.app, "DELETE", &uri, None).await.status, StatusCode::OK);
}

/// regressions/issue-view-states-at-once: editors of several documents store at the same time, and each
/// document keeps its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn editors_store_their_view_states_at_the_same_time() {
    let f = fixture();
    let uri = |document: usize| api(&format!("/kits/view-state?path=art/{document}.mocktext&kit=kit.mock"));
    let body =
        |document: usize, round: usize| view_state(format!(r#"{{"of":{document},"round":{round}}}"#).as_bytes(), &vec![document as u8; 200_000]);
    for document in 0..8 {
        write(&f.root.join(format!("art/{document}.mocktext")), b"hello");
    }
    for round in 0..20 {
        let stores: Vec<_> = (0..8)
            .map(|document| {
                let (app, request) =
                    (f.app.clone(), Request::builder().method("PUT").uri(uri(document)).body(Body::from(body(document, round))).unwrap());
                tokio::spawn(async move { send(&app, request).await })
            })
            .collect();
        for (document, store) in stores.into_iter().enumerate() {
            let answer = store.await.unwrap();
            assert_eq!(answer.status, StatusCode::OK, "document {document}, round {round}: {}", answer.json);
        }
        for document in 0..8 {
            assert!(call(&f.app, "GET", &uri(document), None).await.bytes == body(document, round), "document {document}, round {round}");
        }
    }
    assert_eq!(files_under(&f.data.join("view-state")).len(), 8, "no temporary file stays");
}

#[tokio::test]
async fn a_gateway_without_a_data_folder_keeps_no_view_state() {
    let dir = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    write(&root.join("art/note.mocktext"), b"hello");
    let kits = KitManager::new(Some(root.clone()), vec![(&MOCK, None)]);
    let app = support::app(&kits);
    let answer = call(&app, "GET", &api("/kits/view-state?path=art/note.mocktext&kit=kit.mock"), None).await;
    assert_eq!((answer.status, answer.reason()), (StatusCode::NOT_FOUND, &json!("unsupported")));
}

/// Offers the mock kit and installs nothing.
struct Offer;

impl kition_kits::supply::KitSupply for Offer {
    fn available(&self) -> Vec<&'static KitDefinition> {
        vec![&MOCK]
    }

    fn install(&self, extension: &str) -> Result<kition_kits::definitions::Found, kition_kits::supply::SupplyError> {
        Err(kition_kits::supply::SupplyError::new("off", format!("nothing installs .{extension} here")))
    }
}

#[tokio::test]
async fn a_page_saves_a_document_whose_kit_is_offered_and_not_installed() {
    let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = std::fs::canonicalize(dir.path()).unwrap();
    write(&root.join("note.mocktext"), b"hello");
    let kits = KitManager::new(Some(root.clone()), Vec::new()).with_supply(Arc::new(Offer));
    let app = app_over(kits, None, data.path());
    let put = |uri: String, body: Vec<u8>| {
        let app = app.clone();
        async move { send(&app, Request::builder().method("PUT").uri(uri).body(Body::from(body)).unwrap()).await }
    };
    let saved = put(api("/kits/files?path=note.mocktext&document=note.mocktext"), b"edited".to_vec()).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.json);
    assert_eq!(std::fs::read(root.join("note.mocktext")).unwrap(), b"edited");
    let kept = put(api("/kits/view-state?path=note.mocktext&kit=kit.mock"), view_state(b"{}", b"")).await;
    assert_eq!(kept.status, StatusCode::OK, "{}", kept.json);
    let state = put(api("/kits/kdm-state?path=note.mocktext&kit=kit.mock"), 99u64.to_le_bytes().to_vec()).await;
    assert!(state.json["message"].as_str().unwrap().contains("snapshot's length"), "its body alone is refused: {}", state.json);
    let other = put(api("/kits/view-state?path=note.mocktext&kit=kit.other"), view_state(b"{}", b"")).await;
    assert_eq!(other.status, StatusCode::BAD_REQUEST);
    write(&root.join("x.unknown"), b"a");
    let unknown = put(api("/kits/files?path=x.unknown&document=x.unknown"), b"b".to_vec()).await;
    assert_eq!(unknown.status, StatusCode::BAD_REQUEST, "a file no kit edits");
}

/// A machine with one font, of two weights in one file.
struct OneFont(PathBuf);

impl kition_kit_host::FontSource for OneFont {
    fn families(&self) -> Vec<kition_kit_process_protocol::types::FontFamilyEntry> {
        vec![kition_kit_process_protocol::types::FontFamilyEntry { font_family: "Mock Serif".into(), local_names: Vec::new() }]
    }

    fn faces(&self, wanted: &kition_kit_process_protocol::types::FontUse) -> Vec<kition_kit_host::fonts::FontFace> {
        let face =
            |weight, index| kition_kit_host::fonts::FontFace { path: self.0.clone(), font_family: "Mock Serif".into(), weight, italic: false, index };
        if wanted.font_family == "Mock Serif" { vec![face(400, 0), face(700, 1)] } else { Vec::new() }
    }
}

/// `POST /kits/fonts/match` for the family `family`.
async fn match_font(app: &Router, family: &str) -> support::Answer {
    let request = Request::builder()
        .method("POST")
        .uri(api("/kits/fonts/match"))
        .header("host", HOST)
        .header("kition-token", TOKEN)
        .header("content-type", "application/json")
        .body(Body::from(json!({ "fontFamilies": [{ "fontFamily": family }] }).to_string()))
        .unwrap();
    send_as_is(app, request).await
}

#[tokio::test]
async fn an_editor_page_is_lent_the_fonts_the_kits_are() {
    let dir = tempfile::tempdir().unwrap();
    let font = dir.path().join("serif.ttc");
    write(&font, b"a font file");
    let with = [("kition-token", TOKEN)];
    let kits = KitManager::new(None, vec![(&MOCK, None)]).with_fonts(Arc::new(OneFont(font)));
    let app = app_over(kits, None, dir.path());

    assert_eq!(get(&app, &api("/kits/fonts/font1"), &with).await.status, StatusCode::NOT_FOUND, "nothing is lent before a match");
    assert_eq!(get(&app, &api("/kits/fonts"), &with).await.data(), &json!({ "fontFamilies": [{ "fontFamily": "Mock Serif" }] }));
    let faces = match_font(&app, "Mock Serif").await.data()["faces"].clone();
    let face =
        |weight, index| json!({ "font": "font1", "fontFamily": "Mock Serif", "weight": weight, "italic": false, "index": index, "byteLength": 11 });
    assert_eq!(faces, json!([face(400, 0), face(700, 1)]), "one file, named without its path");
    assert_eq!(match_font(&app, "Other").await.data(), &json!({ "faces": [] }));
    let read = get(&app, &api("/kits/fonts/font1"), &with).await;
    assert_eq!(
        (read.status, read.header("content-type"), read.bytes.as_slice()),
        (StatusCode::OK, Some("application/octet-stream"), &b"a font file"[..])
    );
    for other in ["font2", "font0", "..%2Fserif.ttc", "serif.ttc"] {
        assert_eq!(get(&app, &api(&format!("/kits/fonts/{other}")), &with).await.status, StatusCode::NOT_FOUND, "{other}");
    }
    assert_eq!(get(&app, &api("/kits/fonts"), &[]).await.status, StatusCode::UNAUTHORIZED);

    // A host that lends its kits none lends its pages none.
    let none = app_over(KitManager::new(None, vec![(&MOCK, None)]), None, dir.path());
    assert_eq!(get(&none, &api("/kits/fonts"), &with).await.data(), &json!({ "fontFamilies": [] }));
    assert_eq!(match_font(&none, "Mock Serif").await.data(), &json!({ "faces": [] }));
}
