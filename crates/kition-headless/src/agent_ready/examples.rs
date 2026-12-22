//! The commands a kit's own words show: the `"command": "<id>"` of the fenced examples in its
//! `README.md` and `agent/guide.md` (platform rule K17a). A person and an agent copy those, so each must be a
//! command an agent may run in the kit.

use std::path::Path;

/// The files read, from the kit's repository.
const FILES: [&str; 2] = ["README.md", "agent/guide.md"];

/// A command an example shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Shown {
    /// The file and the line in it: `README.md:168`.
    pub(super) at: String,
    pub(super) command: String,
}

/// Every command the examples of the kit in `repo` show; none of a file that is not there.
pub(super) fn read(repo: &Path) -> Vec<Shown> {
    FILES
        .into_iter()
        .filter_map(|file| std::fs::read(repo.join(file)).ok().map(|bytes| (file, bytes)))
        .flat_map(|(file, bytes)| {
            let shown = commands(&String::from_utf8_lossy(&bytes));
            shown.into_iter().map(move |(line, command)| Shown { at: format!("{file}:{line}"), command })
        })
        .collect()
}

/// The commands the fenced blocks of the Markdown `text` name, each with its line, from 1.
fn commands(text: &str) -> Vec<(usize, String)> {
    let mut found = Vec::new();
    // The open fence: its character and how many.
    let mut open: Option<(char, usize)> = None;
    for (index, line) in text.lines().enumerate() {
        match (open, fence(line)) {
            (None, Some((mark, count, _))) => open = Some((mark, count)),
            (Some((mark, count)), Some((closing, length, true))) if closing == mark && length >= count => open = None,
            (Some(_), _) => found.extend(named(line).into_iter().map(|command| (index + 1, command))),
            (None, None) => {}
        }
    }
    found
}

/// The fence `line` is: its character, how many, and whether nothing follows it (only such a one
/// closes a block).
fn fence(line: &str) -> Option<(char, usize, bool)> {
    let line = line.trim();
    let mark = line.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
    let rest = line.trim_start_matches(mark);
    let count = line.len() - rest.len();
    (count >= 3).then_some((mark, count, rest.is_empty()))
}

/// The command ids `line` gives as `"command": "<id>"`. A placeholder (`<command>`) is no id, and
/// neither is a word without a namespace: a program of an MCP configuration, or an argument of a
/// tool beside the kit's commands (`motion_media`'s `analyze`).
fn named(line: &str) -> Vec<String> {
    line.split("\"command\"")
        .skip(1)
        .filter_map(|rest| rest.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?.split_once('"'))
        .map(|(id, _)| id)
        .filter(|id| id.contains('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')))
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_literal_ids_of_fenced_examples_are_read() {
        let text = r#"
Run `{"command": "prose.isNotAnExample"}` with it.

```json
{"steps": [{"command": "grid.set"}, {"command" :"grid.undo", "params": {}}]}
{"command": "<command>"} {"command": "…"} {"mcpServers": {"kition": {"command": "npx"}}}
```

   ~~~~text
   grid_run {"steps":[{"command":"grid.fill"}]}
   ``` {"command":"grid.inside"}
   ~~~
   {"fix":{"command":"grid.still"}}
   ~~~~
{"command": "prose.after"}
"#;
        // A fence of the other kind, or a shorter one, inside a block is its text.
        let expected = [(5, "grid.set"), (5, "grid.undo"), (10, "grid.fill"), (11, "grid.inside"), (13, "grid.still")];
        assert_eq!(commands(text), expected.map(|(line, id)| (line, id.to_owned())));
        assert_eq!(commands("no example"), []);
    }
}
