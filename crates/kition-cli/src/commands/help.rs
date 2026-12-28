//! The usage of `kition` and of each of its commands, and what a mistake answers: the closest
//! known command and where its usage is, never the whole usage.

use std::process::ExitCode;

pub const USAGE: &str = "\
kition: Kition's kits for AI agents and programs, installed on demand

usage: kition <command> [options]    (kition <command> --help for one command)

kits:
  kition kit list [--json]                 the kits in the index and those installed
  kition kit install <kit>[@<version>]...  install kits; --all installs every kit for here
  kition kit upgrade [<kit>]               move a kit, or every kit not pinned, to its newest
  kition kit remove <kit>...               remove all versions, editors and version pins
  kition kit info <kit> [--json]           a kit's versions, files, protocol and agent tools
  kition kit add <path>                    put a kit built or copied here into the store
  kition kit pack <kit> [--out <folder>]   write the kit in use as an archive for kit add
  kition template new <kit> <template> <file>  a new document from a template
  kition resources list|fetch|clean        the kits' fonts and other files, kept once for all

agents:
  kition agent add <claude|codex|cursor>   register kition mcp as the agent's MCP server kition
  kition agent remove <agent>              remove that registration
  kition agent list                        the agents that have kition registered

media:
  kition media <operation> FILE            inspect, encode or assemble local media

servers:
  kition mcp [--workspace <folder>]        the kits' MCP server on stdio (default: this folder)
  kition serve --workspace <folder>        the Kits Service API on stdio
  kition gateway --workspace <folder>      one workspace's kits and their editors on loopback HTTP

troubleshooting:
  kition doctor [--json]                   check kition, its home, PATH, index, kits and agents
  kition --version | --help

environment:
  KITION_HOME    where kits are kept (default ~/.kition): kits/<kit>/<version>/
  KITION_INDEX   the kit index: an https address or a file (default the npm package @kition/kits)
  KITION_NPM_REGISTRY  the npm registries kits and the index come from, tried first (one address,
                 or several with commas); then npm's own setting (@kition:registry or registry in
                 ~/.npmrc, npm_config_registry), then registry.npmjs.org, then registry.npmmirror.com
  KITION_NPM_SCOPE  the npm scope of the kits and the index (default @kition)
  HTTPS_PROXY, HTTP_PROXY, ALL_PROXY, NO_PROXY   proxies for downloads
";

pub const KIT: &str = "\
usage: kition kit <command> [options]

  list [--json]                 the kits in the index and those installed, with the version in
                                use and the newest
  install <kit>[@<version>]...  install kits (the newest this kition can run); with a version,
                                install that one and keep using it (pinned)
  install --all                 install every kit in the index that this machine can run
  upgrade [<kit>]               move a kit, or every kit not pinned, to the newest version, and
                                remove the older ones; Kition Desktop upgrades those it uses
  remove <kit>...               remove all versions, editors and version pins
  info <kit> [--json]           a kit's versions, files, folder, protocol and agent tools
  add <path>                    put a kit built or copied here into the store
  pack <kit> [--out <folder>]   write the version in use as an archive that kit add takes
  export <kit>... --out <folder>  write kits' editors as a web server serves them to a page

  <kit> is the short name (note) or the kit id (kit.note).
  --index <address or file>     the kit index to read instead of KITION_INDEX or the default
                                (list, install, upgrade, info)

kition kit <command> --help for one command.
";

const KIT_LIST: &str = "\
usage: kition kit list [--json] [--index <address or file>]

The kits in the index and those installed: the version in use, `(pinned)` when it was asked for
by number, `(upgrade)` when the index has a newer one this kition can run, `unavailable` when no
version runs here, and the files each opens. When the index cannot be read, it says so on stderr
and lists the installed kits.
Where Kition Desktop keeps its kits in this home, each kit it uses is listed as downloaded or
available, and one you pinned says so, and which version Kition Desktop wants when that is another.

  --json    the same as JSON: home, platform, index (location, read, stale or error), host (Kition
            Desktop's name and version, or null) and kits, each with its state (downloaded,
            available, or unavailable: no version of it runs here) and the version Kition Desktop
            wants
";

const KIT_INSTALL: &str = "\
usage: kition kit install <kit>[@<version>]... [--index <address or file>] [--progress json]
       kition kit install --all [--index <address or file>] [--progress json]

Installs each kit named: the newest version this kition can run, used from then on; with
@<version>, that version, pinned: it stays when kit upgrade moves the others and when Kition Desktop
comes with another version, until kition kit install <kit> without one. A kit Kition Desktop
uses comes at the version Kition Desktop uses, unless you give a version or --index. --all installs
every kit the index has a build of for this machine. With each kit comes its editor package, when the
index lists one for that version (kition gateway's editor page shows it), checked against the
size and SHA-256 the index gives like the kit itself, and the fonts and other files most of its
documents need, once for all kits (kition resources --help); one that cannot be had now is said, and
tried again when a document needs it. A kit that fails does not stop the others; the exit status is
1 when any failed. On a terminal, each download shows its progress on stderr;
with --progress json, terminal or not, each update is one JSON line on stderr instead, with
kition (progress), name, done and total (bytes).
";

const KIT_UPGRADE: &str = "\
usage: kition kit upgrade [<kit>] [--index <address or file>] [--progress json]

Moves the kit, or every installed kit not pinned, to the newest version this kition can run, with
its editor package, and removes the older versions and their editors. Naming a pinned kit unpins it.
A version that a running program uses stays until the next upgrade. The kits Kition Desktop uses stay
at its version, and are upgraded with Kition Desktop; with --index they go by that index.
";

const KIT_REMOVE: &str = "\
usage: kition kit remove <kit>...

Removes every version of each kit named, including its editors and version pin.
A kit in use stays. A failure leaves the other removals to run and sets the exit status to 1.
";

const KIT_INFO: &str = "\
usage: kition kit info <kit> [--json] [--index <address or file>]

A kit's id, name and files; the versions installed, in use, pinned and in the index; the folder
and executable in use and the protocol it speaks; and the agent tools its kit.json declares.
";

const KIT_ADD: &str = "\
usage: kition kit add <path>

Puts a kit built or copied here into the store, with the checks of an install from the index
(id, version, protocol, executable) and the same one-rename move. <path> is one of:
  - a kit archive: a .tar.gz with kit.json and the executable at its top (what kit pack writes)
  - a folder holding kit.json and the executable it names (headless.executable)
  - a kit executable: its kit.json is the nearest one above it naming it, as --kit finds it
A version installed already stays as it is: remove the kit first to replace it.
";

const KIT_PACK: &str = "\
usage: kition kit pack <kit> [--out <folder>]

Writes the version of the kit in use as kition-<kit>-<version>-<platform>.tar.gz in --out (default
the current folder): kit.json and the executable at its top, as the index's archives, and in
resources/ those of its fonts and other files that are here. kition kit add <file> on another machine
of the same platform installs it, with no network. For a machine that will have none, get all of them
first: kition resources fetch <kit>.
";

const KIT_EXPORT: &str = "\
usage: kition kit export <kit>[@<version>]... --out <folder> [--index <address or file>]

Writes the editors of kits for a web server of your own, for a page that shows them with KitionEmbed
(@kition/sdk/embed): <folder>/<kit>-ui/ each, and once for all of them <folder>/resources/, the
fonts and other files they use, in a folder for each kind (fonts/) and named by their content. Serve
the folder as it is, on another origin than the page's; the page gives KitionEmbed the address of
<kit>-ui/, and the editor finds resources/ beside it. Without a version it is the one in use here, else the newest. A <kit>-ui/ that
is there already is left alone, and its kit fails.
";

pub const RESOURCES: &str = "\
usage: kition resources <command> [options]

  list [--json]             the files the installed kits may use, and which are here
  fetch <kit>...            get every file of these kits now, for a machine without a network later
  fetch --all               the same for every kit installed
  clean                     remove the files that no installed kit lists

The fonts, recordings and other files the kits bring that not every document needs. They are kept
in KITION_HOME/resources once for all kits, in a folder for each kind (fonts/) and named by their
content, and come by themselves: with a kit, or when a document first needs one. `list` says which is
which. The folder may be copied to another machine as it is.

kition resources <command> --help for one command.
";

const RESOURCES_LIST: &str = "\
usage: kition resources list [--json]

Every file the installed kits list, with its size, whether it is here, and the kits that list it;
then the files here that none does.

  --json    the same as JSON: folder, and files (path, file, size, here, kits)
";

const RESOURCES_FETCH: &str = "\
usage: kition resources fetch <kit>...
       kition resources fetch --all

Gets every file the installed kits named (or all of them) list and that is not here, each checked
against the SHA-256 the kit gives. The exit status is 1 when any could not be had.
";

const RESOURCES_CLEAN: &str = "\
usage: kition resources clean

Removes the files that no installed kit lists: those of kits removed or upgraded. One that turns out
to be needed comes again.
";

pub const AGENT: &str = "\
usage: kition agent <command> [options]

  add <claude|codex|cursor> [--workspace <folder>] [--scope user|project]
                    register kition mcp as the agent's MCP server named kition
  remove <agent> [--workspace <folder>] [--scope user|project]
                    remove that registration
  list              the agents that have kition registered, and where

kition agent <command> --help for one command.
";

const AGENT_ADD: &str = "\
usage: kition agent add <claude|codex|cursor> [--workspace <folder>] [--scope user|project]
                        [--app <name>]

Registers this kition as the MCP server named kition, and prints what it ran or wrote. Running it
again renews the registration: the command that starts this kition, and the folder and the app when
you name them. What you set in it (variables, other options of kition mcp) stays in Cursor's file;
Claude Code and Codex have commands that write a registration whole, so one with settings of yours
is left as it is, and you are told what to set by hand. So is a server named kition that kition
agent add did not write. What you set is said by name, never its value. The agent runs this kition
by its absolute path, so it finds it off the PATH; installed with npm, by npm's kition command (npm
install -g @kition/cli), or as npx -y @kition/cli (run through npx), which outlive npm's cache and
upgrades.

  --scope project   (default for claude and cursor) for one folder: --workspace, else the current
                    folder, which is also the folder the server edits. Claude Code: its local
                    scope there (claude mcp add -s local); Cursor: <folder>/.cursor/mcp.json
  --scope user      for every folder. Claude Code: claude mcp add -s user; Codex (user only):
                    codex mcp add; Cursor: ~/.cursor/mcp.json. Without --workspace the server
                    edits the folder the agent works in
  --workspace       the folder the server edits, always
  --app             the name of the app the registration is for, lowercase letters and digits: the
                    app then starts kition mcp --app <name>
";

const AGENT_REMOVE: &str = "\
usage: kition agent remove <claude|codex|cursor> [--workspace <folder>] [--scope user|project]

Removes the MCP server named kition from the agent, with what you set in it, and prints what it ran
or wrote. Without --scope, for the folder and for the user: Claude Code from its local and its user
scope, Cursor from the project file and the user file. A server named kition that kition agent add
did not write stays, and is named.
";

const AGENT_LIST: &str = "\
usage: kition agent list [--workspace <folder>]

For Claude Code, Codex and Cursor: whether the agent is here, and whether kition is registered
with it (for the folder --workspace names, else the current folder, and for the user), as their
files say it. What you set in a registration is said by name, never its value.
";

const DOCTOR: &str = "\
usage: kition doctor [--json] [--index <address or file>]

Checks kition: its version and protocol; the Kition home and whether it can be written; whether
the folder holding this kition (installed with npm: npm's kition command) is on the PATH; whether
the kit index can be read now (or how old the kept copy is); each installed kit in use, started
and asked kit.initialize; which kition gateways run, for which workspace; and which agents have
kition registered. Where Kition Desktop is, also whether the kition it brings is there, which kition
a terminal starts, and the kits you pinned to another version than Kition Desktop wants. Each failed
check ends with the command that fixes it; the exit status is 1 when any check failed.

  --json    the same as JSON: version, protocol, platform, ok, and checks (name, status ok, warn,
            fail or info, detail, fix)
";

const GATEWAY: &str = "\
usage: kition gateway --workspace <folder> [--port <n>] [--stdin-lifetime] [--idle-timeout <s>]
                      [--open [<file>]] [--kit-ui <folder>]... [kit options of kition mcp]
       kition gateway url --workspace <folder> [<file>] [--review]

Serves one workspace's kits on http://127.0.0.1:<port>, as the one process that holds them: an
editor page (/page/?path=<file>) that opens a workspace file in its kit's own editor, the kits'
editor packages (/kits-ui/), the Kit AI bridge to the editors attached to it, the workspace's
files for them, file grants, the agent's drafts for review (/page/review?path=<file>), and the
kits' MCP server, to which kition mcp for the same workspace relays (kition mcp --help). Every
request but GET /health needs the token in the Kition-Token header (a proxy in front adds it), a
page session or a signed URL; non-loopback hosts and other origins are refused.

On start it prints one JSON line on stdout, {\"kition\":\"gateway-ready\", \"url\", \"port\",
\"pid\", \"workspace\", \"protocol\", \"version\", \"apiPrefix\", \"lockfile\"}, and writes the
lockfile KITION_HOME/run/<key>.json (readable by this account only) with the same and the token.
A gateway already serving the workspace makes it print {\"kition\":\"gateway-running\", ...} and
exit with status 3. It stops on SIGINT, SIGTERM or SIGHUP, saves and stops its kits, and removes
its lockfile.

  --workspace <folder>   the folder it serves (one per gateway)
  --port <n>             the port (default 0: one the system picks)
  --stdin-lifetime       stop when stdin closes, so the process that started it takes it along
  --idle-timeout <s>     stop after this many seconds with no request and no editor attached
  --open [<file>]        print on stderr an address that opens the editor page in a browser (it
                         lets one tab in, within two minutes; the tab's session lasts 12 hours)
  --kit-ui <folder>      serve this development build of a kit's editor instead of the store's:
                         an editor package folder (index.html, kit.json) or a kit repository
                         with its editor built in web/dist/
  --unified, --drafts, --guard, --require-basis, --kit, --kits-dir, --sandbox,
  --fonts, --no-system-fonts, --index, --no-install, --call-timeout-secs, --idle-timeout-secs,
  --memory-limit-mib
                         as kition mcp takes them (kition mcp --help)

kition gateway url prints such an address for the gateway already serving the folder; --review
opens the review of the agent's draft of the file.
";

pub const TEMPLATE: &str = "\
usage: kition template <command> [options]

  new <kit> <template> <file>   a new document from a template, made by the kit

kition template <command> --help for one command.
";

const TEMPLATE_NEW: &str = "\
usage: kition template new <kit> <template> <file> [--author <name>] [--title <title>]
                           [--comments keep|drop] [--assets <package>]

Makes the new document <file> from <template> with the installed kit <kit> (its short name or
kit id), which reads the template and writes the new file itself: a document of the kit, or a
package of one with the attachments it refers to; a template format (.dotx) is written as its
document format. The new document has no history and a new internal id where its format keeps
one. <file> must not exist: nothing is ever replaced, and nothing is written when the kit
refuses. On success it prints the result as JSON: name, version, format, lossy (what the
document format could not hold, each a code and a sentence), assets (copied, missing: an
attachment no package held, which never fails) and properties (those written).

  --author <name>       the author's name, in formats that hold one
  --title <title>       the title, in formats that hold one
  --comments keep|drop  keep the template's comments (default drop)
  --assets <package>    a package whose objects give attachment bytes beside the template's
";

/// The usage of `kition <path>` (`["kit", "install"]`), when it has one of its own.
pub fn of(path: &[&str]) -> Option<&'static str> {
    Some(match path {
        [] => USAGE,
        ["kit"] => KIT,
        ["kit", "list"] => KIT_LIST,
        ["kit", "install"] => KIT_INSTALL,
        ["kit", "upgrade"] => KIT_UPGRADE,
        ["kit", "remove"] => KIT_REMOVE,
        ["kit", "info"] => KIT_INFO,
        ["kit", "add"] => KIT_ADD,
        ["kit", "pack"] => KIT_PACK,
        ["kit", "export"] => KIT_EXPORT,
        ["resources"] => RESOURCES,
        ["resources", "list"] => RESOURCES_LIST,
        ["resources", "fetch"] => RESOURCES_FETCH,
        ["resources", "clean"] => RESOURCES_CLEAN,
        ["agent"] => AGENT,
        ["agent", "add"] => AGENT_ADD,
        ["agent", "remove"] => AGENT_REMOVE,
        ["agent", "list"] => AGENT_LIST,
        ["media"] => {
            "usage: kition media <operation> FILE [--output PATH] [--params JSON]

Built into the CLI: assemble, encode-frames, samples, composite, wave, dsp, master, mix, black, levels, cut, sheet
  kition media assemble first.mp4 --params '{\"files\":[\"last.mp4\"],\"audio\":\"mix.wav\"}' --output cut.mp4
  kition media encode-frames - --params '{\"size\":[640,360],\"pixelFormat\":\"rgba\",\"fps\":30,\"frames\":90}' --output shot.mp4
  kition media samples cut.mp4 --params '{\"format\":\"png\",\"startFrame\":12,\"count\":1}' --output still.png

Assemble complete H.264 shots at one frame rate. Set audio to a WAV file,
audioFrom to an MP4 with a matching AAC track, or silent to true.
  kition media wave - --params '{\"sampleRate\":48000,\"channels\":2,\"bits\":32}' --output bus.wav
  kition media dsp - --params '{\"operation\":\"rms\",\"frame\":2048,\"hop\":512}' --output -
composite - --output - reads a straight RGBA background followed by a matching
foreground and writes one RGBA picture. For MP4, encode-frames accepts pixelFormat
rgba-over with one background followed by all foreground frames.
wave and dsp read interleaved little-endian f64 samples. wave stores a 16/24-bit
PCM or 32-bit float recording. dsp streams f64le values to stdout and a report to
stderr. Operations include filter, convolve, correlate, resample, rate, window, peaks,
rms, activeRms, bounds, shortenPauses, centroid, pitch, trim, beats and onsets.
Use size to encode a preview. Output files must be new. samples --output - streams
binary data to stdout and prints the JSON report on stderr.

Motion operations: analyze, probe, frame, contact-sheet, audio-report, decode-audio, cuts-on-beat,
            transcode, remux, trim, concat

Reads local files with the installed Motion kit. The result on stdout is JSON.
Use --output to write a new PNG, WAV, movie or JSON file. Supply extra source files
for concat in params.files, after FILE in playback order. A frame uses the source
resolution by default. Set params.width to request a resized still.

  kition media frame input.mov --params '{\"time\":1.5}' --output still.png
  kition media trim input.mp4 --params '{\"start\":1,\"end\":3}' --output excerpt.mp4
  kition media concat first.mp4 --params '{\"files\":[\"second.mp4\"]}' --output joined.mp4
"
        }
        ["template"] => TEMPLATE,
        ["template", "new"] => TEMPLATE_NEW,
        ["doctor"] => DOCTOR,
        ["gateway"] => GATEWAY,
        _ => return None,
    })
}

/// The commands, each with its subcommands.
pub const COMMANDS: &[(&str, &[&str])] = &[
    ("kit", &["list", "install", "upgrade", "remove", "info", "add", "pack", "export"]),
    ("agent", &["add", "remove", "list"]),
    ("template", &["new"]),
    ("resources", &["list", "fetch", "clean"]),
    ("mcp", &[]),
    ("serve", &[]),
    ("gateway", &[]),
    ("doctor", &[]),
    ("media", &[]),
];

/// Prints the usage of `kition <path>`.
pub fn print(path: &[&str]) -> ExitCode {
    print!("{}", of(path).unwrap_or(USAGE));
    ExitCode::SUCCESS
}

/// The edit distance between `a` and `b` (insertions, deletions, substitutions).
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.chars().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (diagonal + usize::from(x != *y)).min(row[j] + 1).min(above + 1);
            diagonal = above;
        }
    }
    row[b.len()]
}

/// The known command closest to `word` typed after `kition <within>`, as it is typed in full
/// (`kition kit install`): a subcommand of `within`, then a command, then any subcommand.
pub fn closest(within: &[&str], word: &str) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    if let [command] = within {
        for (name, subcommands) in COMMANDS {
            if name == command {
                candidates.extend(subcommands.iter().map(|sub| format!("kition {name} {sub}")));
            }
        }
    }
    candidates.extend(COMMANDS.iter().map(|(name, _)| format!("kition {name}")));
    for (name, subcommands) in COMMANDS {
        candidates.extend(subcommands.iter().map(|sub| format!("kition {name} {sub}")));
    }
    let word = word.to_ascii_lowercase();
    let limit = (word.chars().count() / 3).max(1);
    let mut best: Option<(usize, String)> = None;
    for candidate in candidates {
        let last = candidate.rsplit(' ').next().unwrap_or_default();
        let far = distance(&word, last);
        if far <= limit && best.as_ref().is_none_or(|(known, _)| far < *known) {
            best = Some((far, candidate));
        }
    }
    best.map(|(_, candidate)| candidate)
}

/// An unknown command or subcommand `word` after `kition <within>`: the closest known one, and
/// where the usage is. Exit status 2.
pub fn unknown(within: &[&str], word: &str) -> ExitCode {
    let what = if within.is_empty() { "command".to_owned() } else { format!("{} command", within.join(" ")) };
    let mut message = format!("kition: unknown {what} {word}");
    if let Some(close) = closest(within, word) {
        message.push_str(&format!("; did you mean `{close}`?"));
    }
    let help = if within.is_empty() { "kition --help".to_owned() } else { format!("kition {} --help", within.join(" ")) };
    eprintln!("{message}\nrun `{help}` for the commands");
    ExitCode::from(2)
}

/// A mistake in the arguments of `kition <path>`: what is wrong, and where its usage is. Exit
/// status 2.
pub fn mistake(path: &[&str], message: impl std::fmt::Display) -> ExitCode {
    let command = format!("kition {}", path.join(" "));
    eprintln!("{command}: {message}\nrun `{command} --help` for its usage");
    ExitCode::from(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mistyped_command_names_the_closest() {
        assert_eq!(closest(&[], "install").as_deref(), Some("kition kit install"));
        assert_eq!(closest(&[], "doctr").as_deref(), Some("kition doctor"));
        assert_eq!(closest(&["kit"], "instal").as_deref(), Some("kition kit install"));
        assert_eq!(closest(&["kit"], "rm").as_deref(), None);
        assert_eq!(closest(&["agent"], "ad").as_deref(), Some("kition agent add"));
        assert_eq!(closest(&[], "frobnicate"), None);
    }

    #[test]
    fn the_usage_is_short_and_every_command_has_its_own() {
        assert!(USAGE.lines().count() <= 40, "{} lines", USAGE.lines().count());
        for (name, subcommands) in COMMANDS {
            if !matches!(*name, "mcp" | "serve") {
                assert!(of(&[name]).is_some(), "{name}");
            }
            for sub in *subcommands {
                assert!(of(&[name, sub]).is_some(), "{name} {sub}");
            }
        }
    }
}
