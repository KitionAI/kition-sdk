//! What `<prefix>_check` lists of what a kit found: a file made from a template brings the same fault
//! many times (a picture without a description, a link to a bookmark that is gone), and nobody asked
//! for those to be mended. An agent is given the first of each code and how many more there are, and
//! reads one code whole, a page at a time, when it names it. Every kit's list is cut the same way
//! here; `documents.check` and an environment's scoring take the kit's whole list.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

/// How many diagnostics of one code are listed at most, unless the call names the code.
pub(crate) const OF_A_CODE: usize = 10;
/// How many characters of JSON a list may take. One diagnostic of each code is listed all the same.
pub(crate) const LIST_CHARS: usize = 5_600;

fn code_of(diagnostic: &Value) -> &str {
    diagnostic["code"].as_str().unwrap_or_default()
}

fn chars(diagnostic: &Value) -> usize {
    // The comma after it is counted too.
    diagnostic.to_string().chars().count() + 1
}

/// The first of each code in `found`, in the kit's order, and how many of each code were left out.
/// The last of a code that is about the whole document stays: it says how many more there are that
/// the kit itself did not list (KitAgent A21a).
pub(crate) fn first_of_each(found: &[Value]) -> (Vec<Value>, Map<String, Value>) {
    let mut of_code: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, diagnostic) in found.iter().enumerate() {
        of_code.entry(code_of(diagnostic)).or_default().push(at);
    }
    let whole_document = |at: usize| found[at]["target"].as_object().is_none_or(Map::is_empty);
    let sizes: Vec<usize> = found.iter().map(chars).collect();
    let mut most = OF_A_CODE;
    loop {
        let mut kept: Vec<usize> = Vec::new();
        let mut left_out = Map::new();
        for (code, all) in &of_code {
            let last = all.last().copied().filter(|last| all.len() > most && whole_document(*last));
            let listed = all.iter().copied().take(most).chain(last).collect::<Vec<_>>();
            if listed.len() < all.len() {
                left_out.insert((*code).to_owned(), Value::from(all.len() - listed.len()));
            }
            kept.extend(listed);
        }
        let size: usize = kept.iter().map(|at| sizes[*at]).sum::<usize>() + Value::Object(left_out.clone()).to_string().len();
        if most == 1 || size <= LIST_CHARS {
            kept.sort_unstable();
            return (kept.into_iter().map(|at| found[at].clone()).collect(), left_out);
        }
        most -= 1;
    }
}

/// The diagnostics of `code` from the `start`th on, as many as fit, and how many there are of it.
pub(crate) fn of_code(found: &[Value], code: &str, start: usize) -> (Vec<Value>, usize) {
    let all: Vec<&Value> = found.iter().filter(|diagnostic| code_of(diagnostic) == code).collect();
    let mut size = 0;
    let page = all
        .iter()
        .skip(start)
        .take_while(|diagnostic| {
            let first = size == 0;
            size += chars(diagnostic);
            first || size <= LIST_CHARS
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

    #[test]
    fn the_first_of_each_code_is_listed_and_the_rest_counted() {
        let mut found: Vec<Value> = (0..132).map(|at| fault("k.no-text", at, "No text.")).collect();
        found.insert(3, fault("k.broken", 0, "Broken."));
        let (listed, left_out) = first_of_each(&found);
        assert_eq!(listed.len(), OF_A_CODE + 1);
        assert_eq!(listed[3]["code"], "k.broken", "in the kit's order");
        assert_eq!(Value::Object(left_out), json!({ "k.no-text": 122 }));
        let few = found[..5].to_vec();
        assert_eq!(first_of_each(&few), (few.clone(), Map::new()), "a short list is whole");
        assert_eq!(first_of_each(&[]), (Vec::new(), Map::new()));
    }

    #[test]
    fn long_faults_of_many_codes_still_fit_and_every_code_is_there() {
        let found: Vec<Value> = (0..400).map(|at| fault(&format!("k.code-{}", at % 12), at, &"long ".repeat(40))).collect();
        let (listed, left_out) = first_of_each(&found);
        assert!(Value::Array(listed.clone()).to_string().chars().count() <= LIST_CHARS);
        let codes: std::collections::BTreeSet<&str> = listed.iter().map(code_of).collect();
        assert_eq!(codes.len(), 12);
        let counted: u64 = left_out.values().filter_map(Value::as_u64).sum();
        assert_eq!(counted as usize + listed.len(), found.len());
        let huge: Vec<Value> = (0..30).map(|at| fault(&format!("k.code-{at}"), at, &"x".repeat(1_000))).collect();
        assert_eq!(first_of_each(&huge).0.len(), 30, "one of each code whatever it takes");
    }

    /// KitAgent A21a: the last invalid value says how many more there are.
    #[test]
    fn the_one_that_says_how_many_more_stays() {
        let mut found: Vec<Value> = (0..20).map(|at| fault("k.invalid-value", at, "Stored.")).collect();
        found.push(json!({ "code": "k.invalid-value", "severity": "warning", "target": {}, "message": "500 more stored values." }));
        let (listed, left_out) = first_of_each(&found);
        assert_eq!(listed.len(), OF_A_CODE + 1);
        assert_eq!(listed[OF_A_CODE]["message"], "500 more stored values.");
        assert_eq!(left_out["k.invalid-value"], 10);
    }

    #[test]
    fn one_code_is_read_whole_page_by_page() {
        let found: Vec<Value> = (0..200).map(|at| fault(if at % 2 == 0 { "k.a" } else { "k.b" }, at, &"long ".repeat(20))).collect();
        let mut read = Vec::new();
        loop {
            let (page, total) = of_code(&found, "k.a", read.len());
            assert_eq!(total, 100);
            assert!(!page.is_empty() && Value::Array(page.clone()).to_string().chars().count() <= LIST_CHARS + 2);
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
