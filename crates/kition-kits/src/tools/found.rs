//! What `<prefix>_check` lists of what a kit found: a file made from a template brings the same fault
//! many times (a picture without a description, a link to a bookmark that is gone), and nobody asked
//! for those to be mended. An agent is given the first of each code and how many more there are, and
//! reads one code whole, a page at a time, when it names it. Every kit's list is cut the same way
//! here; `documents.check` and an environment's scoring take the kit's whole list.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

/// How many diagnostics of one code are listed at most, unless the call names the code.
pub(crate) const OF_A_CODE: usize = 10;
/// How many characters a check's answer takes at most, its summary and its JSON as they are sent
/// ([`super::KitToolOutput::text`]). What a call adds to any answer is besides: with it an answer is
/// about 6,000.
pub(crate) const ANSWER_CHARS: usize = 5_700;
/// How many characters of a message are left of one that is shortened, more while there is room.
const SHORT: [usize; 3] = [300, 150, 75];

fn code_of(diagnostic: &Value) -> &str {
    diagnostic["code"].as_str().unwrap_or_default()
}

fn chars(diagnostic: &Value) -> usize {
    // The comma after it is counted too.
    diagnostic.to_string().chars().count() + 1
}

/// How much of what was found an answer lists; the codes it does not list are counted.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Cut {
    /// How many codes, the first in the kit's order: errors come first.
    codes: usize,
    /// How many of each code.
    most: usize,
    /// The characters of a message, in a diagnostic that says nothing but where; `None` lists a
    /// diagnostic as the kit found it.
    message: Option<usize>,
}

impl Cut {
    /// Every code is counted and none listed.
    pub(crate) const COUNTS: Self = Self { codes: 0, most: 0, message: None };
}

/// What an answer may list, the most first: the first ten of each code or fewer, then one of each
/// with its message shortened, then one of fewer codes. The first that fits is what is sent.
pub(crate) fn cuts(found: &[Value]) -> impl Iterator<Item = Cut> + use<> {
    let codes = by_code(found).len();
    let whole = (1..=OF_A_CODE).rev().map(move |most| Cut { codes, most, message: None });
    let short = SHORT.into_iter().map(move |message| Cut { codes, most: 1, message: Some(message) });
    let fewer = (1..codes).rev().map(|codes| Cut { codes, most: 1, message: Some(SHORT[SHORT.len() - 1]) });
    whole.chain(short).chain(fewer)
}

/// What an answer lists of what was found.
#[derive(Debug, PartialEq)]
pub(crate) struct Listed {
    pub diagnostics: Vec<Value>,
    /// How many of each code are not listed.
    pub left_out: Map<String, Value>,
    /// One of them was shortened.
    pub shortened: bool,
}

/// Where the diagnostics of each code are in `found`, in the order of the first of each.
fn by_code(found: &[Value]) -> Vec<(&str, Vec<usize>)> {
    let mut of_code: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, diagnostic) in found.iter().enumerate() {
        of_code.entry(code_of(diagnostic)).or_default().push(at);
    }
    let mut codes: Vec<_> = of_code.into_iter().collect();
    codes.sort_by_key(|(_, all)| all.first().copied());
    codes
}

/// What `cut` lists of `found`, in the kit's order, and how many of each code it leaves out. The last
/// of a code that is about the whole document stays: it says how many more there are that the kit
/// itself did not list (KitAgent A21a).
pub(crate) fn first_of_each(found: &[Value], cut: Cut) -> Listed {
    let whole_document = |at: usize| found[at]["target"].as_object().is_none_or(Map::is_empty);
    let mut kept: Vec<usize> = Vec::new();
    let mut left_out = Map::new();
    for (nth, (code, all)) in by_code(found).into_iter().enumerate() {
        let most = if nth < cut.codes { cut.most } else { 0 };
        let last = all.last().copied().filter(|last| most > 0 && all.len() > most && whole_document(*last));
        let listed: Vec<usize> = all.iter().copied().take(most).chain(last).collect();
        if listed.len() < all.len() {
            left_out.insert(code.to_owned(), Value::from(all.len() - listed.len()));
        }
        kept.extend(listed);
    }
    kept.sort_unstable();
    let mut shortened = false;
    let diagnostics = kept
        .into_iter()
        .map(|at| match cut.message.and_then(|message| shorten(&found[at], message)) {
            Some(short) => {
                shortened = true;
                short
            }
            None => found[at].clone(),
        })
        .collect();
    Listed { diagnostics, left_out, shortened }
}

/// `diagnostic` with `message` characters of its message at most and none of what mends it, which a
/// call that names its code gives; its message ends with an ellipsis then. `None` when it is no longer
/// than that.
fn shorten(diagnostic: &Value, message: usize) -> Option<Value> {
    let said = diagnostic["message"].as_str().unwrap_or_default();
    let mut short = Map::new();
    for member in ["code", "severity", "target"] {
        if let Some(value) = diagnostic.get(member) {
            short.insert(member.to_owned(), value.clone());
        }
    }
    let whole =
        said.chars().count() <= message && diagnostic.as_object().is_none_or(|all| all.keys().all(|key| key == "message" || short.contains_key(key)));
    if whole {
        return None;
    }
    let said: String = said.chars().take(message).collect();
    short.insert("message".to_owned(), Value::from(format!("{}\u{2026}", said.trim_end())));
    Some(Value::Object(short))
}

/// The diagnostics of `code` from the `start`th on, as they were found and as many as fit, one at
/// least, and how many there are of it.
pub(crate) fn of_code(found: &[Value], code: &str, start: usize) -> (Vec<Value>, usize) {
    let all: Vec<&Value> = found.iter().filter(|diagnostic| code_of(diagnostic) == code).collect();
    let mut size = 0;
    let page = all
        .iter()
        .skip(start)
        .take_while(|diagnostic| {
            let first = size == 0;
            size += chars(diagnostic);
            first || size <= ANSWER_CHARS
        })
        .map(|diagnostic| (*diagnostic).clone())
        .collect();
    (page, all.len())
}

/// Each code found and how often, for a call that named another.
pub(crate) fn codes(found: &[Value]) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for diagnostic in found {
        *counts.entry(code_of(diagnostic)).or_default() += 1;
    }
    counts.into_iter().map(|(code, count)| format!("`{code}` ({count})")).collect::<Vec<_>>().join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fault(code: &str, at: usize, message: &str) -> Value {
        json!({ "code": code, "severity": "warning", "target": { "objectId": format!("shape:{at}") }, "message": message })
    }

    /// The first cut whose list takes `room` characters at most.
    fn fitting(found: &[Value], room: usize) -> Listed {
        cuts(found).map(|cut| first_of_each(found, cut)).find(|listed| size(listed) <= room).expect("a few fit")
    }

    fn size(listed: &Listed) -> usize {
        Value::from(listed.diagnostics.clone()).to_string().chars().count() + Value::from(listed.left_out.clone()).to_string().chars().count()
    }

    #[test]
    fn the_first_of_each_code_is_listed_and_the_rest_counted() {
        let mut found: Vec<Value> = (0..132).map(|at| fault("k.no-text", at, "No text.")).collect();
        found.insert(3, fault("k.broken", 0, "Broken."));
        let listed = fitting(&found, ANSWER_CHARS);
        assert_eq!(listed.diagnostics.len(), OF_A_CODE + 1);
        assert_eq!(listed.diagnostics[3]["code"], "k.broken", "in the kit's order");
        assert_eq!((Value::Object(listed.left_out), listed.shortened), (json!({ "k.no-text": 122 }), false));
        for whole in [&found[..5], &[]] {
            let all = Listed { diagnostics: whole.to_vec(), left_out: Map::new(), shortened: false };
            assert_eq!(fitting(whole, ANSWER_CHARS), all, "a short list is whole");
        }
    }

    #[test]
    fn long_faults_of_many_codes_still_fit_and_every_code_is_there() {
        let found: Vec<Value> = (0..400).map(|at| fault(&format!("k.code-{}", at % 12), at, &"long ".repeat(40))).collect();
        let listed = fitting(&found, ANSWER_CHARS);
        assert!(!listed.shortened && size(&listed) <= ANSWER_CHARS);
        let codes: std::collections::BTreeSet<&str> = listed.diagnostics.iter().map(code_of).collect();
        assert_eq!(codes.len(), 12);
        let counted: u64 = listed.left_out.values().filter_map(Value::as_u64).sum();
        assert_eq!(counted as usize + listed.diagnostics.len(), found.len());
    }

    /// When one of each does not fit, their messages are shortened, and what mends them is read with the
    /// code; when that does not fit either, the last codes are counted alone.
    #[test]
    fn a_list_that_does_not_fit_is_shortened_and_names_every_code() {
        let mut found: Vec<Value> = (0..30).map(|at| fault(&format!("k.code-{at}"), at, &"x".repeat(1_000))).collect();
        found[0]["fix"] = json!({ "command": "shape.setText", "params": { "text": "y".repeat(900) } });
        found[1]["message"] = json!("Short.");
        let listed = fitting(&found, ANSWER_CHARS);
        assert!(size(&listed) <= ANSWER_CHARS && listed.shortened && listed.left_out.is_empty(), "{listed:?}");
        assert_eq!(listed.diagnostics.len(), 30);
        assert_eq!(listed.diagnostics[1], found[1], "one that is short stays as it is");
        for (short, whole) in listed.diagnostics.iter().zip(&found) {
            assert_eq!((&short["code"], &short["severity"], &short["target"]), (&whole["code"], &whole["severity"], &whole["target"]));
        }
        assert!(
            listed.diagnostics[0]["message"].as_str().is_some_and(|message| message.ends_with("x\u{2026}")) && listed.diagnostics[0]["fix"].is_null()
        );

        let many: Vec<Value> = (0..300).map(|at| fault(&format!("k.code-{:03}", at % 150), at, &"x".repeat(1_000))).collect();
        let listed = fitting(&many, ANSWER_CHARS);
        assert!(size(&listed) <= ANSWER_CHARS && !listed.diagnostics.is_empty());
        let mut named: std::collections::BTreeSet<&str> = listed.left_out.keys().map(String::as_str).collect();
        named.extend(listed.diagnostics.iter().map(code_of));
        assert_eq!(named.len(), 150, "a code that is not listed is counted");
        assert_eq!((listed.left_out["k.code-000"].clone(), listed.left_out["k.code-149"].clone()), (json!(1), json!(2)));
    }

    /// KitAgent A21a: the last invalid value says how many more there are.
    #[test]
    fn the_one_that_says_how_many_more_stays() {
        let mut found: Vec<Value> = (0..20).map(|at| fault("k.invalid-value", at, "Stored.")).collect();
        found.push(json!({ "code": "k.invalid-value", "severity": "warning", "target": {}, "message": "500 more stored values." }));
        let listed = fitting(&found, ANSWER_CHARS);
        assert_eq!(listed.diagnostics.len(), OF_A_CODE + 1);
        assert_eq!(listed.diagnostics[OF_A_CODE]["message"], "500 more stored values.");
        assert_eq!(listed.left_out["k.invalid-value"], 10);
    }

    #[test]
    fn one_code_is_read_whole_page_by_page() {
        let found: Vec<Value> = (0..200).map(|at| fault(if at % 2 == 0 { "k.a" } else { "k.b" }, at, &"long ".repeat(20))).collect();
        let mut read = Vec::new();
        loop {
            let (page, total) = of_code(&found, "k.a", read.len());
            assert_eq!(total, 100);
            assert!(!page.is_empty() && Value::Array(page.clone()).to_string().chars().count() <= ANSWER_CHARS + 2);
            read.extend(page);
            if read.len() == total {
                break;
            }
        }
        assert_eq!(read, found.iter().filter(|fault| fault["code"] == "k.a").cloned().collect::<Vec<_>>());
        assert_eq!(of_code(&found, "k.none", 0), (Vec::new(), 0));
        assert_eq!(codes(&found), "`k.a` (100), `k.b` (100)");
    }
}
