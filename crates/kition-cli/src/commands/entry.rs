//! What an agent has registered as the server `kition` already. `kition agent add` writes how to start
//! this `kition` again, and keeps what the person put in the entry: variables in `env`, other options
//! of `kition mcp`, any other setting. An entry that does not start `kition mcp` is somebody's own, and
//! is not written over.

use serde_json::{Map, Value, json};

use super::shell_quote;

/// How an agent is to start this `kition`.
pub struct Server<'a> {
    /// The program and its first arguments.
    pub start: Vec<String>,
    /// The app the registration was named for.
    pub app: Option<&'a str>,
    /// The folder to edit, when the registration is for one.
    pub workspace: Option<String>,
    /// What stands for the folder the agent works in, for an agent that has to be told.
    pub open_folder: Option<&'static str>,
}

/// An entry written again.
pub struct Renewed {
    pub entry: Value,
    /// What the person has in it, by name.
    pub kept: Vec<String>,
}

impl Server<'_> {
    /// The entry of an agent that has none.
    pub fn entry(&self) -> Value {
        self.written(Map::new(), None, None, Vec::new())
    }

    /// `old`, the entry that is there, for this `kition`: as the person has it but for the command, the
    /// app and the folder named now. `None` when `old` does not start `kition mcp`: what in it is the
    /// person's cannot be told.
    pub fn renewed(&self, old: &Value) -> Option<Renewed> {
        let words: Vec<String> = std::iter::once(old.get("command")?)
            .chain(old.get("args")?.as_array()?)
            .map(|word| word.as_str().map(str::to_owned))
            .collect::<Option<_>>()?;
        let (mut app, mut workspace, mut others) = (None, None, Vec::new());
        let mut words = served(&words)?.iter();
        while let Some(word) = words.next() {
            let (name, value) = word.split_once('=').map_or((word.as_str(), None), |(name, value)| (name, Some(value.to_owned())));
            let given = match name {
                "--app" => &mut app,
                "--workspace" => &mut workspace,
                _ => {
                    others.push(word.clone());
                    continue;
                }
            };
            *given = Some(value.or_else(|| words.next().cloned())?);
        }
        let settings = old.as_object()?.iter().filter_map(|(name, value)| match (name.as_str(), value) {
            ("command" | "args" | "type", _) => None,
            ("env", Value::Object(env)) => (!env.is_empty()).then(|| format!("env {}", names(env))),
            (name, _) => Some(name.to_owned()),
        });
        let kept = settings.chain((!others.is_empty()).then(|| quoted(&others))).collect();
        Some(Renewed { entry: self.written(old.as_object()?.clone(), app, workspace, others), kept })
    }

    fn written(&self, mut entry: Map<String, Value>, app: Option<String>, workspace: Option<String>, others: Vec<String>) -> Value {
        let mut words = self.start.iter().cloned();
        entry.insert("command".to_owned(), json!(words.next().unwrap_or_default()));
        let mut args: Vec<String> = words.chain(["mcp".to_owned()]).collect();
        if let Some(app) = self.app.map(str::to_owned).or(app) {
            args.extend(["--app".to_owned(), app]);
        }
        if let Some(workspace) = self.workspace.clone().or(workspace).or(self.open_folder.map(str::to_owned)) {
            args.extend(["--workspace".to_owned(), workspace]);
        }
        args.extend(others);
        entry.insert("args".to_owned(), json!(args));
        Value::Object(entry)
    }
}

/// What follows `mcp` in the words that start `kition mcp`, in each form `kition agent add` registers
/// ([`kition_cli::launcher::Started::command`]); `None` of any others.
fn served(words: &[String]) -> Option<&[String]> {
    let (program, rest) = words.split_first()?;
    let file = program.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    let name = [".exe", ".cmd", ".bat"].iter().find_map(|end| file.strip_suffix(end)).unwrap_or(&file);
    match (name, rest) {
        ("kition", [command, rest @ ..]) if command == "mcp" => Some(rest),
        ("npx", [yes, package, command, rest @ ..]) if yes == "-y" && package == "@kition/cli" && command == "mcp" => Some(rest),
        ("cmd", [run, rest @ ..]) if run.eq_ignore_ascii_case("/c") => served(rest),
        _ => None,
    }
}

fn names(settings: &Map<String, Value>) -> String {
    settings.keys().map(String::as_str).collect::<Vec<_>>().join(" ")
}

fn quoted(words: &[String]) -> String {
    words.iter().map(|word| shell_quote(word)).collect::<Vec<_>>().join(" ")
}

/// The command and arguments of `entry` as one command line.
pub fn command_line(entry: &Value) -> String {
    let command = entry.get("command").and_then(Value::as_str).unwrap_or_default();
    let args = entry.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(shell_quote);
    std::iter::once(shell_quote(command)).chain(args).collect::<Vec<_>>().join(" ")
}

/// `entry` for a person to read: what it starts, or the address it names, and the names of the variables
/// it sets. Their values may be secrets.
pub fn shown(entry: &Value) -> String {
    let what = match (entry["command"].as_str(), entry["url"].as_str()) {
        (Some(_), _) => command_line(entry),
        (None, Some(url)) => url.to_owned(),
        _ => "no command".to_owned(),
    };
    match entry["env"].as_object().filter(|env| !env.is_empty()) {
        Some(env) => format!("{what}, with env {}", names(env)),
        None => what,
    }
}

/// The arguments with which `claude` and `codex` take `entry` as the server `name`, in `scope` where there
/// are scopes, and the same with nothing in them that may be a secret.
pub fn add_args(name: &str, scope: Option<&str>, entry: &Value) -> [Vec<String>; 2] {
    let object = entry.as_object().cloned().unwrap_or_default();
    let scope = scope.map(|scope| ["-s".to_owned(), scope.to_owned()]).into_iter().flatten();
    let words = |words: &[&str]| words.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>();
    let plain = object.iter().all(|(name, value)| match name.as_str() {
        "command" | "args" => true,
        "type" => value == "stdio",
        "env" => value.as_object().is_some_and(|env| env.values().all(Value::is_string)),
        _ => false,
    });
    let hidden = "…";
    if !plain {
        // As Claude Code keeps it: `mcp add` has no words for the rest.
        let mut safe = object.clone();
        for part in ["env", "headers"] {
            for value in safe.get_mut(part).and_then(Value::as_object_mut).into_iter().flat_map(Map::values_mut) {
                *value = json!(hidden);
            }
        }
        let args = |entry: Map<String, Value>| -> Vec<String> {
            let entry = Value::Object(entry).to_string();
            words(&["mcp", "add-json"]).into_iter().chain(scope.clone()).chain([name.to_owned(), entry]).collect()
        };
        return [args(object), args(safe)];
    }
    let start =
        [entry["command"].as_str().unwrap_or_default()].into_iter().chain(entry["args"].as_array().into_iter().flatten().filter_map(Value::as_str));
    let start: Vec<String> = start.map(str::to_owned).collect();
    let args = |secret: bool| -> Vec<String> {
        let env = entry["env"].as_object().into_iter().flatten();
        let env = env
            .flat_map(|(name, value)| ["--env".to_owned(), format!("{name}={}", if secret { hidden } else { value.as_str().unwrap_or_default() })]);
        let named = words(&["mcp", "add"]).into_iter().chain(env).chain(scope.clone()).chain(words(&[name, "--"]));
        named.chain(start.iter().cloned()).collect()
    };
    [args(false), args(true)]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server<'a>(start: &[&str], app: Option<&'a str>, workspace: Option<&str>) -> Server<'a> {
        let start = start.iter().map(|word| (*word).to_owned()).collect();
        Server { start, app, workspace: workspace.map(str::to_owned), open_folder: None }
    }

    #[test]
    fn an_entry_of_kitions_is_known_in_every_form_it_is_registered_in() {
        let now = server(&["/new/kition"], None, None);
        for start in [
            &["/old/kition"][..],
            &["kition"],
            &[r"C:\Users\Ana Li\.kition\desktop\bin\KITION.exe"],
            &["cmd", "/c", r"C:\npm\kition.cmd"],
            &["npx", "-y", "@kition/cli"],
            &["cmd", "/C", "npx", "-y", "@kition/cli"],
        ] {
            let (command, args) = start.split_first().unwrap();
            let args: Vec<&str> = args.iter().copied().chain(["mcp", "--workspace", "/w"]).collect();
            let renewed = now.renewed(&json!({ "command": command, "args": args })).unwrap_or_else(|| panic!("{start:?}"));
            assert_eq!(renewed.entry, json!({ "command": "/new/kition", "args": ["mcp", "--workspace", "/w"] }));
            assert!(renewed.kept.is_empty());
        }
        for theirs in [
            json!({ "command": "/usr/bin/env", "args": ["A=1", "/old/kition", "mcp"] }),
            json!({ "command": "npx", "args": ["-y", "@kition/cli@0.1.0", "mcp"] }),
            json!({ "command": "/old/kition", "args": ["gateway"] }),
            json!({ "command": "/old/kition" }),
            json!({ "command": "/old/kition", "args": ["mcp", 3] }),
            json!({ "command": "/old/kition", "args": ["mcp", "--workspace"] }),
            json!({ "url": "https://kition.example.test/mcp" }),
            json!("kition mcp"),
        ] {
            assert!(now.renewed(&theirs).is_none(), "{theirs}");
        }
    }

    #[test]
    fn what_the_person_set_stays_and_what_is_named_now_is_written() {
        let old = json!({
            "command": "/old/kition", "args": ["mcp", "--guard", "strict", "--app=old", "--workspace", "/w", "--fonts", "/a b"],
            "env": { "TOKEN": "secret" }, "timeout": 5, "type": "stdio",
        });
        let renewed = server(&["npx", "-y", "@kition/cli"], Some("cursor"), None).renewed(&old).unwrap();
        let args = json!(["-y", "@kition/cli", "mcp", "--app", "cursor", "--workspace", "/w", "--guard", "strict", "--fonts", "/a b"]);
        assert_eq!(renewed.entry, json!({ "command": "npx", "args": args, "env": { "TOKEN": "secret" }, "timeout": 5, "type": "stdio" }));
        assert_eq!(renewed.kept, ["env TOKEN", "timeout", "--guard strict --fonts '/a b'"]);
        let renewed = server(&["/k"], None, Some("/v")).renewed(&old).unwrap();
        assert_eq!(renewed.entry["args"], json!(["mcp", "--app", "old", "--workspace", "/v", "--guard", "strict", "--fonts", "/a b"]));
        assert_eq!(shown(&old), "/old/kition mcp --guard strict --app=old --workspace /w --fonts '/a b', with env TOKEN");
    }

    #[test]
    fn a_secret_is_given_to_the_agent_and_not_shown() {
        let entry = json!({ "type": "stdio", "command": "/k/kition", "args": ["mcp"], "env": { "TOKEN": "secret" } });
        let [args, safe] = add_args("kition", Some("user"), &entry);
        assert_eq!(args, ["mcp", "add", "--env", "TOKEN=secret", "-s", "user", "kition", "--", "/k/kition", "mcp"]);
        assert_eq!(safe, ["mcp", "add", "--env", "TOKEN=…", "-s", "user", "kition", "--", "/k/kition", "mcp"]);
        let [args, safe] = add_args("kition", None, &json!({ "command": "/k/kition", "args": ["mcp"] }));
        assert_eq!(args, ["mcp", "add", "kition", "--", "/k/kition", "mcp"]);
        assert_eq!(args, safe);

        let mut entry = entry;
        entry["timeout"] = json!(5);
        let [args, safe] = add_args("kition", Some("local"), &entry);
        assert_eq!(args[..5], ["mcp", "add-json", "-s", "local", "kition"]);
        assert_eq!(serde_json::from_str::<Value>(&args[5]).unwrap(), entry);
        assert!(safe[5].contains("TOKEN") && !safe[5].contains("secret"), "{safe:?}");
    }
}
