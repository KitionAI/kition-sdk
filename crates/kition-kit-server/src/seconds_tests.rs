//! A connection that asks for [`TIME_SECONDS_FEATURE`] at `kit.initialize` reads and writes every
//! time as seconds; every other connection is answered exactly as before. Driven through the
//! server's own connection loop over an in-memory pipe, against a kit that declares ticks and
//! refuses a time that is not a whole number, as kition-headless's gate does.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::{Arc, Mutex};

use kition_kdm::tick::TICKS_PER_SECOND as TICKS;
use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, ReadHalf, WriteHalf};

use crate::backend::{CommandSummary, Describe, DocumentInfo, Executed, Host, KitBackend, OpenRequest, Screenshot, ScreenshotRequest, Written};
use crate::protocol::{Origin, RpcError, TIME_SECONDS_FEATURE};
use crate::server::{Shared, connection, shared_for_tests};

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/// What the kit was given: each command's params and each batch's ops, as the kit saw them.
#[derive(Default)]
struct Seen {
    executed: Vec<Map<String, Value>>,
    batches: Vec<Value>,
}

/// A kit with one command whose `start` is a time in ticks, and an object model whose clips keep
/// their `start` in ticks.
struct Clock {
    seen: Arc<Mutex<Seen>>,
    start: i64,
}

fn info() -> DocumentInfo {
    DocumentInfo {
        id: "1".into(),
        name: "a.clock".into(),
        title: "a".into(),
        format: "clock".into(),
        read_only: false,
        dirty: false,
        can_undo: false,
        can_redo: false,
        conflict: false,
    }
}

fn unused<T>() -> Result<T, RpcError> {
    Err(RpcError::internal("not in this test"))
}

impl KitBackend for Clock {
    fn kit_id(&self) -> &str {
        "kit.clock"
    }
    fn kit_version(&self) -> &str {
        "0.0.1"
    }
    fn capabilities(&self) -> Value {
        json!({ "surfaces": ["headless"], "formats": { "open": ["clock"], "save": ["clock"], "export": [] }, "features": ["view.describe"] })
    }
    fn set_host(&mut self, _host: Host) {}
    fn open(&mut self, _request: OpenRequest<'_>) -> Result<DocumentInfo, RpcError> {
        Ok(info())
    }
    fn document(&mut self, _id: &str) -> Result<DocumentInfo, RpcError> {
        Ok(info())
    }
    fn documents(&mut self) -> Vec<DocumentInfo> {
        vec![info()]
    }
    fn activate(&mut self, _id: &str) -> Result<(), RpcError> {
        Ok(())
    }
    fn save(&mut self, _id: &str, _target: Option<&str>, _format: Option<&str>) -> Result<(DocumentInfo, Written), RpcError> {
        unused()
    }
    fn export(&mut self, _id: &str, _target: &str, _format: &str, _options: Option<&Map<String, Value>>) -> Result<Written, RpcError> {
        unused()
    }
    fn close(&mut self, _id: &str, _discard_changes: bool) -> Result<(), RpcError> {
        Ok(())
    }
    fn commands(&mut self, _id: Option<&str>) -> Result<Vec<CommandSummary>, RpcError> {
        Ok(vec![CommandSummary {
            id: "clip.move".into(),
            title: "Move Clip".into(),
            description: None,
            group: "clip".into(),
            params: json!({ "type": "object", "properties": {
                "start": { "type": "integer", "unit": "tick", "description": "Where it starts." },
                "name": { "type": "string" }
            } }),
            output: Some(json!({ "type": "object", "properties": { "at": { "type": "integer", "unit": "tick" } } })),
            mutates: true,
            enabled: true,
            menu: Vec::new(),
            shortcut: None,
            keywords: Vec::new(),
        }])
    }
    /// The kit's gate: `start` is a whole number of ticks.
    fn execute(&mut self, _id: &str, _command: &str, params: Map<String, Value>, _origin: Origin) -> Result<Executed, RpcError> {
        let Some(start) = params.get("start").and_then(Value::as_i64) else {
            return Err(RpcError::invalid_params("`start` is a whole number of ticks"));
        };
        self.start = start;
        self.seen.lock().unwrap().executed.push(params);
        Ok(Executed { changed: true, result: Some(json!({ "at": start })) })
    }
    fn screenshot(&mut self, _id: &str, _request: &ScreenshotRequest) -> Result<Screenshot, RpcError> {
        unused()
    }
    fn describe(&mut self, _id: &str) -> Result<Describe, RpcError> {
        Ok(Describe { summary: "A clock.".into(), state: Map::new() })
    }
    fn check(&mut self, _id: &str) -> Result<Value, RpcError> {
        Ok(
            json!({ "diagnostics": [{ "code": "clock.gap", "severity": "warning", "message": "A gap.", "target": { "objectId": "clip:1", "time": TICKS / 4 } }] }),
        )
    }
    fn model(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        match method {
            "model.describe" => {
                Ok(json!({ "types": { "Clip": { "fields": { "start": { "kind": "integer", "unit": "tick" }, "name": { "kind": "string" } } } } }))
            }
            "model.batch" => {
                self.seen.lock().unwrap().batches.push(params["ops"].clone());
                Ok(json!({ "objects": [{ "id": "clip:1", "type": "Clip", "fields": { "start": self.start, "name": "A" } }] }))
            }
            _ => Err(RpcError::new(RpcError::METHOD_NOT_FOUND, format!("method not found: {method}"))),
        }
    }
}

/// One client connection to the server: the requests it sends and the lines it reads back.
struct Client {
    write: WriteHalf<DuplexStream>,
    read: BufReader<ReadHalf<DuplexStream>>,
    next: i64,
}

impl Client {
    async fn connect(shared: &Arc<Shared<Clock>>) -> Self {
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        let (reader, writer) = tokio::io::split(theirs);
        tokio::spawn(connection(Arc::clone(shared), Box::new(reader), Box::new(writer)));
        let (read, write) = tokio::io::split(ours);
        Self { write, read: BufReader::new(read), next: 0 }
    }

    /// Sends `method` with `params` written as `params_text`, and answers the response's text.
    async fn raw(&mut self, method: &str, params_text: &str) -> String {
        self.next += 1;
        let line = format!(r#"{{"jsonrpc":"2.0","id":{},"method":"{method}","params":{params_text}}}"#, self.next);
        self.write.write_all(line.as_bytes()).await.unwrap();
        self.write.write_all(b"\n").await.unwrap();
        loop {
            let mut answer = String::new();
            assert!(self.read.read_line(&mut answer).await.unwrap() > 0, "the connection closed");
            let parsed: Value = serde_json::from_str(&answer).unwrap();
            // Notifications (file.didChangeState) go to every connection.
            if parsed.get("id") == Some(&json!(self.next)) {
                return answer.trim_end().to_owned();
            }
        }
    }

    async fn call(&mut self, method: &str, params: Value) -> Value {
        let text = self.raw(method, &params.to_string()).await;
        serde_json::from_str(&text).unwrap()
    }

    async fn initialize(&mut self, role: &str, features: &[&str]) -> Value {
        let mut params = json!({ "protocolVersion": 1, "token": TOKEN, "role": role, "client": { "name": "test", "version": "1" } });
        if role == "host" {
            params["hostServices"] = json!(["storage"]);
        }
        if !features.is_empty() {
            params["features"] = json!(features);
        }
        self.call("kit.initialize", params).await
    }
}

fn shared() -> (Arc<Shared<Clock>>, Arc<Mutex<Seen>>) {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let backend = Clock { seen: Arc::clone(&seen), start: 0 };
    (shared_for_tests(backend, TOKEN), seen)
}

fn execute(start: &str) -> String {
    format!(r#"{{"documentId":"1","command":"clip.move","params":{{"start":{start}}},"origin":"agent"}}"#)
}

fn features(initialized: &Value) -> Vec<String> {
    serde_json::from_value(initialized["result"]["capabilities"]["features"].clone()).unwrap()
}

#[tokio::test]
async fn a_connection_that_asks_for_seconds_reads_and_writes_seconds() {
    let (shared, seen) = shared();
    let mut host = Client::connect(&shared).await;
    host.initialize("host", &[]).await;
    let mut agent = Client::connect(&shared).await;
    let initialized = agent.initialize("agent", &[TIME_SECONDS_FEATURE]).await;
    assert_eq!(features(&initialized), ["view.describe", "model.describe", "model.batch", TIME_SECONDS_FEATURE]);

    // The list shows the time as seconds.
    let listed = agent.call("command.list", json!({})).await;
    let command = &listed["result"]["commands"][0];
    assert_eq!(
        command["params"]["properties"]["start"],
        json!({ "type": "number", "unit": "s", "description": "Where it starts. In seconds, on the composition's or sequence's time (a JSON number, `1.5`)." })
    );
    assert_eq!(command["output"]["properties"]["at"]["unit"], "s");

    // 1.5 seconds is accepted, and the kit (its gate) is given the tick.
    let moved: Value = serde_json::from_str(&agent.raw("command.execute", &execute("1.5")).await).unwrap();
    assert_eq!(moved["result"], json!({ "changed": true, "result": { "at": 1.5 } }), "{moved}");
    assert_eq!(seen.lock().unwrap().executed[0]["start"], json!(381_024_000_000_i64));
    // A whole number is seconds too, never ticks.
    let moved: Value = serde_json::from_str(&agent.raw("command.execute", &execute("2")).await).unwrap();
    assert_eq!(moved["result"]["result"]["at"], json!(2));
    assert_eq!(seen.lock().unwrap().executed[1]["start"], json!(2 * TICKS));
    // Any other form is refused before the kit sees it.
    let refused: Value = serde_json::from_str(&agent.raw("command.execute", &execute(r#"{"seconds":1}"#)).await).unwrap();
    assert!(refused["error"]["message"].as_str().unwrap().contains("`params.start` is a time"), "{refused}");
    assert_eq!(seen.lock().unwrap().executed.len(), 2);

    // A batch's values are read as seconds, and what it reads back is seconds.
    let batch = json!({ "documentId": "1", "origin": { "kind": "agent", "principal": "test" }, "ops": [
        { "op": "set", "target": "clip:1", "field": "start", "value": 0.5 },
        { "op": "command", "id": "clip.move", "params": { "start": 0.25 } }
    ] });
    let read = agent.call("model.batch", batch).await;
    assert_eq!(read["result"]["objects"][0]["fields"], json!({ "start": 2, "name": "A" }), "{read}");
    assert_eq!(
        seen.lock().unwrap().batches[0],
        json!([
            { "op": "set", "target": "clip:1", "field": "start", "value": TICKS / 2 },
            { "op": "command", "id": "clip.move", "params": { "start": TICKS / 4 } }
        ])
    );

    // A diagnostic's time is seconds.
    let checked = agent.call("file.check", json!({ "documentId": "1" })).await;
    assert_eq!(checked["result"]["diagnostics"][0]["target"]["time"], json!(0.25));
}

/// Past 2^50 ticks (about 74 minutes) a float no longer holds every tick: the connection reads
/// the number's text and writes the answer's seconds as text.
#[tokio::test]
async fn a_long_time_reads_and_writes_exactly() {
    let (shared, seen) = shared();
    let mut host = Client::connect(&shared).await;
    host.initialize("host", &[]).await;
    let mut agent = Client::connect(&shared).await;
    agent.initialize("agent", &[TIME_SECONDS_FEATURE]).await;
    let tick = kition_kdm::tick::Tick::new((1_i64 << 53) - 12_345).unwrap();
    let text = tick.seconds_text();
    let answer = agent.raw("command.execute", &execute(&text)).await;
    assert_eq!(seen.lock().unwrap().executed[0]["start"], json!(tick.ticks()));
    assert!(answer.contains(&format!(r#""at":{text}"#)), "{answer} should write {text}");
}

/// Without the feature, nothing changes: the list shows ticks, 1.5 is refused by the kit's gate
/// and 2 is two ticks; a host's and an agent's connection answer the same bytes as each other.
#[tokio::test]
async fn a_connection_that_does_not_ask_is_answered_as_before() {
    let (shared, seen) = shared();
    let mut host = Client::connect(&shared).await;
    let initialized = host.initialize("host", &[]).await;
    assert_eq!(features(&initialized), ["view.describe", "model.describe", "model.batch"]);
    let mut agent = Client::connect(&shared).await;
    let initialized = agent.initialize("agent", &[]).await;
    assert_eq!(features(&initialized), ["view.describe", "model.describe", "model.batch"]);
    // A feature this kit does not know is ignored.
    let mut other = Client::connect(&shared).await;
    assert_eq!(features(&other.initialize("agent", &["time.frames"]).await), ["view.describe", "model.describe", "model.batch"]);

    let listed = agent.raw("command.list", "{}").await;
    let parsed: Value = serde_json::from_str(&listed).unwrap();
    assert_eq!(
        parsed["result"]["commands"][0]["params"]["properties"]["start"],
        json!({ "type": "integer", "unit": "tick", "description": "Where it starts." })
    );
    assert_eq!(listed, other.raw("command.list", "{}").await);

    let refused: Value = serde_json::from_str(&agent.raw("command.execute", &execute("1.5")).await).unwrap();
    assert!(refused["error"]["message"].as_str().unwrap().contains("`start` is a whole number of ticks"), "{refused}");
    let moved = agent.raw("command.execute", &execute("2")).await;
    assert_eq!(seen.lock().unwrap().executed[0]["start"], json!(2));
    assert_eq!(moved, r#"{"id":4,"jsonrpc":"2.0","result":{"changed":true,"result":{"at":2}}}"#);
    let checked = host.call("file.check", json!({ "documentId": "1" })).await;
    assert_eq!(checked["result"]["diagnostics"][0]["target"]["time"], json!(TICKS / 4));
    let read = host
        .call(
            "model.batch",
            json!({ "documentId": "1", "origin": { "kind": "user" }, "ops": [{ "op": "set", "target": "clip:1", "field": "start", "value": 3 }] }),
        )
        .await;
    assert_eq!(read["result"]["objects"][0]["fields"]["start"], json!(2));
    assert_eq!(seen.lock().unwrap().batches[0], json!([{ "op": "set", "target": "clip:1", "field": "start", "value": 3 }]));
}
