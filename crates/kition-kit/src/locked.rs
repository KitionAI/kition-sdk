//! What a kit says when a command would change a locked object.
//!
//! An object whose `locked` is true is not changed, moved or deleted by any command, a person's or
//! an agent's. A person unlocks it in the editor; an agent may lock an object and never unlock one.
//! The kit's engine holds the rule in one place, on what a command changed, and answers these words
//! with the reason [`crate::failure::CommandFailure::Disabled`], so every kit says the same.

/// The refusal of a command that would change, move or delete the locked `object` (its id as the
/// kit's reads give it, `shape:12`).
#[must_use]
pub fn change_refused(object: &str) -> String {
    format!("`{object}` is locked: it can't be changed, moved or deleted until a person unlocks it in the editor")
}

/// The refusal of an agent's command that would unlock `object`.
#[must_use]
pub fn unlock_refused(object: &str) -> String {
    format!("`{object}` is locked, and only a person unlocks an object: ask them to unlock it in the editor")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_names_the_object_and_who_can_unlock_it() {
        for text in [change_refused("shape:12"), unlock_refused("shape:12")] {
            assert!(text.contains("`shape:12` is locked"), "{text}");
            assert!(text.contains("person") && text.contains("in the editor"), "{text}");
        }
    }
}
