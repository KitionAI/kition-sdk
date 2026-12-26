//! What an agent has registered as the server `kition` already. `kition agent add` renews an entry that
//! starts `kition mcp`: how this `kition` is started, and the app and folder that are named now. All else
//! in it is the person's, and may be a secret: it is spoken of by name and never shown. An entry that
//! starts anything else is somebody's own.

use std::path::Path;

use serde_json::Value;

use super::shell_quote;

/// How an agent is to start this `kition`.
pub struct Server<'a> {
    /// The program and its first arguments.
    pub start: Vec<String>,
    /// The app the registration is for, when it is named now.
    pub app: Option<&'a str>,
    /// The folder to edit, when it is named now.
    pub workspace: Option<String>,
    /// The folder of a new registration when none is named.
    pub folder: Option<String>,
}

impl Server<'_> {
    /// The entry of an agent that has none.
    pub fn entry(&self) -> Ours {
        let app = self.app.map(str::to_owned);
        let workspace = self.workspace.clone().or(self.folder.clone());
        Ours { start: self.start.clone(), app, workspace, more: Vec::new(), settings: Vec::new() }
    }

    /// `old` as it is but for the command and what is named now.
    pub fn renewed(&self, old: &Ours) -> Ours {
        let app = self.app.map(str::to_owned).or(old.app.clone());
        let workspace = self.workspace.clone().or(old.workspace.clone());
        Ours { start: self.start.clone(), app, workspace, ..old.clone() }
    }
}

/// An entry that starts `kition mcp` in a form that `kition agent add` registers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ours {
    start: Vec<String>,
    app: Option<String>,
    workspace: Option<String>,
    /// The arguments a person added.
    more: Vec<String>,
    /// What a person set beside the command and its arguments, by name.
    settings: Vec<String>,
}

impl Ours {
    /// The entry an agent keeps as `entry`; `None` when it starts anything but `kition mcp`.
    pub fn read(entry: &Value) -> Option<Self> {
        let words: Vec<String> = std::iter::once(entry.get("command")?)
            .chain(entry.get("args")?.as_array()?)
            .map(|word| word.as_str().map(str::to_owned))
            .collect::<Option<_>>()?;
        let given = served(&words)?;
        let start = words[..words.len() - given.len() - 1].to_vec();
        let (mut app, mut workspace, mut more) = (None, None, Vec::new());
        let mut given = given.iter();
        while let Some(word) = given.next() {
            let (name, value) = word.split_once('=').map_or((word.as_str(), None), |(name, value)| (name, Some(value.to_owned())));
            let known = match name {
                "--app" => &mut app,
                "--workspace" => &mut workspace,
                _ => {
                    more.push(word.clone());
                    continue;
                }
            };
            *known = Some(value.or_else(|| given.next().cloned())?);
        }
        let settings = entry.as_object()?.iter().filter_map(|(name, value)| match name.as_str() {
            "command" | "args" => None,
            // Claude Code writes both itself.
            "type" if value == "stdio" => None,
            "env" => value.as_object().map_or_else(|| Some(name.clone()), |env| (!env.is_empty()).then(|| format!("env {}", names(env.keys())))),
            _ => Some(name.clone()),
        });
        Some(Self { start, app, workspace, more, settings: settings.collect() })
    }

    /// Whether an agent's own command writes the whole of it again: nothing in it is a person's.
    pub fn is_plain(&self) -> bool {
        self.more.is_empty() && self.settings.is_empty()
    }

    /// Whether the server edits exactly `folder`.
    pub fn edits(&self, folder: &Path) -> bool {
        self.workspace.as_deref().is_some_and(|workspace| Path::new(workspace) == folder)
    }

    /// Whether a person added arguments.
    pub fn has_more(&self) -> bool {
        !self.more.is_empty()
    }

    /// What a person has in it, by name.
    pub fn persons(&self) -> String {
        let options = self.more.iter().filter(|word| word.starts_with("--")).map(|word| word.split('=').next().unwrap_or(word).to_owned());
        let mut options: Vec<String> = options.collect();
        if options.is_empty() && self.has_more() {
            options.push("other arguments".to_owned());
        }
        self.settings.iter().cloned().chain(options).collect::<Vec<_>>().join(", ")
    }

    /// The program and its arguments, without those a person added.
    pub fn own_words(&self) -> Vec<String> {
        let named = [("--app", &self.app), ("--workspace", &self.workspace)];
        let named = named.into_iter().filter_map(|(name, value)| Some([name.to_owned(), value.clone()?])).flatten();
        self.start.iter().cloned().chain(["mcp".to_owned()]).chain(named).collect()
    }

    /// The program and all of its arguments.
    pub fn words(&self) -> Vec<String> {
        self.own_words().into_iter().chain(self.more.iter().cloned()).collect()
    }

    /// The command line for a person to read, and the names of what is the person's in it.
    pub fn shown(&self) -> String {
        let line = quoted(&self.own_words());
        if self.is_plain() { line } else { format!("{line}, with what you set: {}", self.persons()) }
    }
}

/// What follows `mcp` in the words that start `kition mcp`, in each form `kition agent add` registers
/// ([`kition_cli::launcher::Started::command`]); `None` of any others.
fn served(words: &[String]) -> Option<&[String]> {
    let (program, rest) = words.split_first()?;
    let file = program.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    let name = [".exe", ".cmd", ".bat"].iter().find_map(|end| file.strip_suffix(end)).unwrap_or(&file);
    // The two that are found on the PATH are registered without a folder.
    let bare = *program == file;
    match (name, rest) {
        ("kition", [command, rest @ ..]) if command == "mcp" => Some(rest),
        ("npx", [yes, package, command, rest @ ..]) if bare && yes == "-y" && package == "@kition/cli" && command == "mcp" => Some(rest),
        ("cmd", [run, rest @ ..]) if bare && run.eq_ignore_ascii_case("/c") => served(rest),
        _ => None,
    }
}

fn names<'a>(names: impl Iterator<Item = &'a String>) -> String {
    names.map(String::as_str).collect::<Vec<_>>().join(" ")
}

/// `words` as one command line.
pub fn quoted(words: &[String]) -> String {
    words.iter().map(|word| shell_quote(word)).collect::<Vec<_>>().join(" ")
}

/// What an entry that is not kition's starts, for a person to know it by: the program's name alone, for its
/// folder, arguments and address may tell what is nobody's business.
pub fn starts(entry: &Value) -> String {
    match entry.get("command").and_then(Value::as_str) {
        // One with a space in it may be a whole command line.
        Some(command) if !command.contains(char::is_whitespace) => format!("it starts {}", command.rsplit(['/', '\\']).next().unwrap_or_default()),
        Some(_) => "it starts another program".to_owned(),
        None if entry.get("url").is_some() => "it is at an address".to_owned(),
        None => "it starts no program".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn server<'a>(start: &[&str], app: Option<&'a str>, workspace: Option<&str>) -> Server<'a> {
        let start = start.iter().map(|word| (*word).to_owned()).collect();
        Server { start, app, workspace: workspace.map(str::to_owned), folder: Some("/here".to_owned()) }
    }

    #[test]
    fn an_entry_of_kitions_is_known_in_every_form_it_is_registered_in() {
        let now = server(&["/new/kition"], None, None);
        assert_eq!(now.entry().words(), ["/new/kition", "mcp", "--workspace", "/here"]);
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
            // As Claude Code keeps what it was told.
            let old = Ours::read(&json!({ "type": "stdio", "command": command, "args": args, "env": {} })).unwrap_or_else(|| panic!("{start:?}"));
            assert!(old.is_plain() && old.persons().is_empty());
            assert_eq!(old.words()[..start.len()], *start);
            assert_eq!(now.renewed(&old).words(), ["/new/kition", "mcp", "--workspace", "/w"], "the folder somebody set stays");
        }
        for theirs in [
            json!({ "command": "/usr/bin/env", "args": ["A=1", "/old/kition", "mcp"] }),
            json!({ "command": "npx", "args": ["-y", "@kition/cli@0.1.0", "mcp"] }),
            json!({ "command": "/work/npx", "args": ["-y", "@kition/cli", "mcp"] }),
            json!({ "command": "/work/cmd", "args": ["/c", "kition", "mcp"] }),
            json!({ "command": "/old/kition", "args": ["gateway"] }),
            json!({ "command": "/old/kition" }),
            json!({ "command": "/old/kition", "args": ["mcp", 3] }),
            json!({ "command": "/old/kition", "args": ["mcp", "--workspace"] }),
            json!({ "url": "https://kition.example.test/mcp" }),
            json!("kition mcp"),
            json!(null),
        ] {
            assert!(Ours::read(&theirs).is_none(), "{theirs}");
        }
    }

    #[test]
    fn what_the_person_set_is_known_by_name_and_stays() {
        let old = json!({
            "command": "/old/kition", "args": ["mcp", "--index", "https://me:s3cret@example.test", "--app=old", "--workspace", "/w", "--guard=s3cret"],
            "env": { "TOKEN": "s3cret" }, "timeout": 5, "type": "stdio",
        });
        let old = Ours::read(&old).unwrap();
        assert!(!old.is_plain() && old.has_more() && old.edits(Path::new("/w")) && !old.edits(Path::new("/")));
        let named = "env TOKEN, timeout, --index, --guard";
        assert_eq!(old.persons(), named);
        assert_eq!(old.shown(), format!("/old/kition mcp --app old --workspace /w, with what you set: {named}"));

        let new = server(&["npx", "-y", "@kition/cli"], Some("cursor"), None).renewed(&old);
        let more = ["--index", "https://me:s3cret@example.test", "--guard=s3cret"];
        assert_eq!(new.own_words(), ["npx", "-y", "@kition/cli", "mcp", "--app", "cursor", "--workspace", "/w"]);
        assert_eq!(new.words()[8..], more);
        assert_eq!(new.persons(), named);
        assert_eq!(server(&["/k"], None, Some("/v")).renewed(&old).own_words(), ["/k", "mcp", "--app", "old", "--workspace", "/v"]);
        assert_eq!(server(&["/old/kition"], Some("old"), Some("/w")).renewed(&old), old, "there is nothing to renew");
    }

    /// Whatever stands beside the command and its arguments is a setting, also one that turns something off.
    #[test]
    fn a_setting_that_is_false_or_empty_is_one() {
        for (name, value) in
            [("enabled", json!(false)), ("enabled_tools", json!([])), ("cwd", json!(null)), ("type", json!("sse")), ("env", json!([]))]
        {
            let mut entry = json!({ "command": "kition", "args": ["mcp"] });
            entry[name] = value;
            let ours = Ours::read(&entry).unwrap();
            assert_eq!((ours.is_plain(), ours.persons().as_str()), (false, name));
        }
        let ours = Ours::read(&json!({ "command": "kition", "args": ["mcp", "s3cret"] })).unwrap();
        assert_eq!((ours.is_plain(), ours.persons().as_str()), (false, "other arguments"));
    }

    #[test]
    fn a_strangers_entry_is_told_by_its_programs_name() {
        for (entry, said) in [
            (json!({ "command": "/opt/s3cret/bin/node", "args": ["--key", "s3cret"] }), "it starts node"),
            (json!({ "command": r"C:\s3cret\node.exe" }), "it starts node.exe"),
            (json!({ "command": "node --key s3cret/x" }), "it starts another program"),
            (json!({ "url": "https://example.test/mcp?token=s3cret" }), "it is at an address"),
            (json!("s3cret"), "it starts no program"),
        ] {
            assert_eq!(starts(&entry), said);
        }
    }
}
