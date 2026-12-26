//! Changes to the text of a JSON file that is a person's: the order of its members, its spaces and
//! everything else that is not changed stay as they are written.

use std::ops::Range;

use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::value::RawValue;

/// The members of an object, in their order, each with the text of its value.
struct Members<'a>(Vec<(String, &'a RawValue)>);

impl<'de> Deserialize<'de> for Members<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Each;
        impl<'de> Visitor<'de> for Each {
            type Value = Members<'de>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut members = Vec::new();
                while let Some(member) = map.next_entry()? {
                    members.push(member);
                }
                Ok(Members(members))
            }
        }
        deserializer.deserialize_map(Each)
    }
}

/// The names in the text `object`, in their order, and where the value of each is. Refused when it is no
/// object, or has a name twice: which of the two counts is not said.
fn members(object: &str) -> Result<Vec<(String, Range<usize>)>, String> {
    let Members(read) = serde_json::from_str(object).map_err(|_| "it is not a JSON object".to_owned())?;
    let mut members: Vec<(String, Range<usize>)> = Vec::new();
    for (name, value) in read {
        if members.iter().any(|(there, _)| *there == name) {
            return Err(format!("it has {name} twice"));
        }
        // The value is a part of `object`.
        let start = value.get().as_ptr() as usize - object.as_ptr() as usize;
        members.push((name, start..start + value.get().len()));
    }
    Ok(members)
}

/// Where the inside of `object` starts and ends.
fn inside(object: &str) -> Range<usize> {
    object.find('{').map_or(0, |at| at + 1)..object.rfind('}').unwrap_or(object.len())
}

/// `object`, a JSON text, with `value`, one too, at `path`; the objects on the way are made when they are
/// missing.
pub fn set(object: &str, path: &[&str], value: &str) -> Result<String, String> {
    set_in(object, "", path, value)
}

/// [`set`] in an object whose line is indented by `indent`.
fn set_in(object: &str, indent: &str, path: &[&str], value: &str) -> Result<String, String> {
    let [name, rest @ ..] = path else { return Ok(value.to_owned()) };
    let members = members(object)?;
    if let Some((_, old)) = members.iter().find(|(there, _)| there == name) {
        let before = &object[..old.start];
        let line = before.rsplit_once('\n').map(|(_, line)| &line[..line.len() - line.trim_start().len()]);
        let new = set_in(&object[old.clone()], line.unwrap_or(indent), rest, value)?;
        return Ok(format!("{before}{new}{}", &object[old.end..]));
    }
    let inside = inside(object);
    let made = |space: &str| -> Result<String, String> {
        let indent = space.rsplit_once('\n').map_or(indent, |(_, indent)| indent);
        Ok(format!("{space}\"{name}\": {}", set_in("{}", indent, rest, value)?))
    };
    match members.last() {
        // As the first member is written.
        Some((_, last)) => {
            let text = &object[inside];
            let new = made(&text[..text.len() - text.trim_start().len()])?;
            Ok(format!("{},{new}{}", &object[..last.end], &object[last.end..]))
        }
        None => Ok(format!("{}{}\n{indent}{}", &object[..inside.start], made(&format!("\n{indent}  "))?, &object[inside.end..])),
    }
}

/// `object`, a JSON text, without the member at `path`, when there is one.
pub fn without(object: &str, path: &[&str]) -> Result<String, String> {
    let [name, rest @ ..] = path else { return Ok(object.to_owned()) };
    let members = members(object)?;
    let Some(at) = members.iter().position(|(there, _)| there == name) else { return Ok(object.to_owned()) };
    let value = members[at].1.clone();
    if !rest.is_empty() {
        return Ok(format!("{}{}{}", &object[..value.start], without(&object[value.clone()], rest)?, &object[value.end..]));
    }
    let inside = inside(object);
    let gone = match at.checked_sub(1).map(|before| &members[before].1) {
        Some(before) => before.end..value.end,
        // The comma after it goes with the first one.
        None if members.len() > 1 => inside.start..value.end + object[value.end..].find(',').map_or(0, |comma| comma + 1),
        None => inside,
    };
    Ok([&object[..gone.start], &object[gone.end..]].concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KITION: [&str; 2] = ["servers", "kition"];

    /// Written as a person may: no order, their own spaces, and names that are written in another way.
    const FILE: &str = "{\n    \"z\": 1.0,\n    \"servers\": {\n        \"b\": { \"env\": {\"K\":\"\\u00e9\"}, \"args\": [ ] },\n        \"a\": {}\n    },\n    \"y\" : [1,2]\n}\n";

    #[test]
    fn a_member_is_set_and_the_rest_stays_as_it_is_written() {
        let one = set(FILE, &[KITION[0], KITION[1], "command"], "\"/k\"").unwrap();
        let both = set(&one, &[KITION[0], KITION[1], "args"], "[\"mcp\"]").unwrap();
        let added = "\"a\": {},\n        \"kition\": {\n          \"command\": \"/k\",\n          \"args\": [\"mcp\"]\n        }\n    },";
        assert_eq!(both, FILE.replace("\"a\": {}\n    },", added));
        // Again: what is there is replaced, and nothing beside it.
        let again = set(&both, &[KITION[0], KITION[1], "command"], "\"/new\"").unwrap();
        assert_eq!(again, both.replace("\"/k\"", "\"/new\""));
        assert_eq!(without(&again, &KITION).unwrap(), FILE);

        for (text, set_to) in [
            ("{}", "{\n  \"servers\": {\n    \"kition\": 1\n  }\n}"),
            ("{\n}\n", "{\n  \"servers\": {\n    \"kition\": 1\n  }\n}\n"),
            ("{\"a\":2}", "{\"a\":2,\"servers\": {\n  \"kition\": 1\n}}"),
            ("{\n  \"servers\": {}\n}", "{\n  \"servers\": {\n    \"kition\": 1\n  }\n}"),
            ("{ \"servers\": { \"kition\" : null } }", "{ \"servers\": { \"kition\" : 1 } }"),
            (r#"{"servers":{"\u006bition":[2]}}"#, r#"{"servers":{"\u006bition":1}}"#),
        ] {
            assert_eq!(set(text, &KITION, "1").unwrap(), set_to);
        }
    }

    #[test]
    fn a_member_is_taken_away_wherever_it_stands() {
        for (text, left) in [
            (r#"{"servers":{"kition":1}}"#, r#"{"servers":{}}"#),
            (r#"{"servers":{ "kition": {"a":[1,2]}, "b": 2 }}"#, r#"{"servers":{ "b": 2 }}"#),
            (r#"{"servers":{ "a": 1, "kition": {"a":{}} , "b": 2 }}"#, r#"{"servers":{ "a": 1 , "b": 2 }}"#),
            (r#"{"servers":{ "a": 1, "kition": "}," }}"#, r#"{"servers":{ "a": 1 }}"#),
            (r#"{"servers":{"a":1}}"#, r#"{"servers":{"a":1}}"#),
            (r#"{"kition":1}"#, r#"{"kition":1}"#),
        ] {
            assert_eq!(without(text, &KITION).unwrap(), left);
        }
    }

    #[test]
    fn a_text_that_can_be_read_in_two_ways_is_refused() {
        for (text, why) in [
            (r#"{"servers":{"kition":1,"kition":2}}"#, "it has kition twice"),
            (r#"{"servers":{},"servers":{}}"#, "it has servers twice"),
            (r#"{"servers":[]}"#, "it is not a JSON object"),
            (r#"{"servers":{}"#, "it is not a JSON object"),
            ("s3cret", "it is not a JSON object"),
        ] {
            assert_eq!(set(text, &KITION, "1").unwrap_err(), why, "{text}");
            assert_eq!(without(text, &KITION).unwrap_err(), why, "{text}");
        }
    }
}
