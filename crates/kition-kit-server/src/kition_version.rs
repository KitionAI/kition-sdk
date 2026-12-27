//! The oldest Kition a kit works with, asked of the client at `kit.initialize` (Kit Process
//! Protocol section 4). An older Kition does not know what the kit's manifest or object model says since
//! (a type of time it converts for the agent), and would take it for something else without a word.

use crate::protocol::ClientInfo;
use crate::{ErrorReason, RpcError};

/// The three numbers of a Kition version: 0.2.12 is `[0, 2, 12]`.
pub type KitionVersion = [u64; 3];

/// What Kition calls itself at `kit.initialize` (`client.name`), with Kition's version: its app, its
/// command line tool and its MCP server as the first, a kit it starts on its own as the second.
const KITION: [&str; 2] = ["Kition", "kition-kit-host"];

/// The three numbers of `version`, without what follows them (`0.2.12-rc.1`).
fn numbers(version: &str) -> Option<KitionVersion> {
    let mut parts = version.split(['-', '+']).next()?.split('.').map(|part| part.parse().ok());
    let numbers = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(numbers)
}

/// Refuses `client` when it is a Kition older than the `oldest` the kit works with. Another client
/// speaks for itself, and so does one whose version cannot be read.
pub(crate) fn check(kit: &str, oldest: Option<KitionVersion>, client: &ClientInfo) -> Result<(), RpcError> {
    let Some(oldest) = oldest.filter(|_| KITION.contains(&client.name.as_str())) else { return Ok(()) };
    if numbers(&client.version).is_none_or(|version| version >= oldest) {
        return Ok(());
    }
    let [major, minor, patch] = oldest;
    let detail = format!("{kit} needs Kition {major}.{minor}.{patch} or newer, and this is Kition {}. Update Kition to use it.", client.version);
    // A host shows the message of an error, not its data: the sentence is both.
    Err(RpcError { message: detail.clone(), ..RpcError::kit_detail(ErrorReason::UnsupportedProtocol, detail) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(name: &str, version: &str, oldest: Option<KitionVersion>) -> bool {
        check("kit.test", oldest, &ClientInfo { name: name.into(), version: version.into() }).is_err()
    }

    /// The numbers are compared, not the text: 0.2.9 is older than 0.2.12, which is older than a version
    /// that ends in a date.
    #[test]
    fn an_older_kition_is_one_with_lower_numbers() {
        let oldest = Some([0, 2, 12]);
        for older in ["0.2.11", "0.2.9", "0.1.40", "0.2.11-rc.1"] {
            assert!(refused("Kition", older, oldest) && refused("kition-kit-host", older, oldest), "{older}");
        }
        for new_enough in ["0.2.12", "0.2.13", "0.3.0", "1.0.0", "0.2.2026122615", "0.2.12+local"] {
            assert!(!refused("Kition", new_enough, oldest) && !refused("kition-kit-host", new_enough, oldest), "{new_enough}");
        }
        assert!(refused("Kition", "0.2.12", Some([0, 2, 2026122615])));
    }

    #[test]
    fn another_client_an_unreadable_version_and_a_kit_that_says_nothing_are_not_refused() {
        for (name, version) in [("my-app", "0.0.1"), ("kition", "0.0.1"), ("Kition", ""), ("Kition", "0.2"), ("Kition", "0.2.1.1"), ("Kition", "dev")]
        {
            assert!(!refused(name, version, Some([0, 2, 12])), "{name} {version}");
        }
        assert!(!refused("Kition", "0.0.1", None));
    }
}
