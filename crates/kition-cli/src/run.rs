//! Asking another program something, and waiting for it no longer than is said: a program found on
//! the PATH, or that an app left somewhere, may never end.

use std::io::{Error, ErrorKind, Read};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

/// The most of what a program says that is kept of each of its outputs.
const SAID: usize = 1024 * 1024;

/// How long the outputs are waited for once the program ended: one that it started and left running may
/// keep them open.
const LEFT_OPEN: Duration = Duration::from_secs(1);

/// Runs `command`, which gets no input, to its end, and answers how it ended and what it said. One that
/// has not ended within `limit` is stopped, and that is an error ([`ErrorKind::TimedOut`]).
pub fn within(command: &mut Command, limit: Duration) -> std::io::Result<Output> {
    let until = Instant::now() + limit;
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let said = [child.stdout.take().map(heard), child.stderr.take().map(heard)];
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            ended => {
                let _ = child.kill();
                let _ = child.wait();
                ended?;
                return Err(Error::new(ErrorKind::TimedOut, format!("it did not end within {} s", limit.as_secs())));
            }
        }
    };
    let until = Instant::now() + LEFT_OPEN;
    let [stdout, stderr] = said.map(|said| said.map(|said| all(&said, until)).unwrap_or_default());
    Ok(Output { status, stdout, stderr })
}

/// What `output` says, piece by piece as it comes. All of it is read, so the program is never kept from
/// ending, and what is over [`SAID`] is dropped.
fn heard(mut output: impl Read + Send + 'static) -> Receiver<Vec<u8>> {
    let (send, said) = channel();
    std::thread::spawn(move || {
        let (mut piece, mut kept) = ([0; 4096], 0);
        loop {
            let length = match output.read(&mut piece) {
                Ok(0) => return,
                Ok(length) => length.min(SAID - kept),
                Err(error) if error.kind() == ErrorKind::Interrupted => 0,
                Err(_) => return,
            };
            kept += length;
            if length > 0 && send.send(piece[..length].to_vec()).is_err() {
                return;
            }
        }
    });
    said
}

/// Everything that comes of `said` until its end, or `until`.
fn all(said: &Receiver<Vec<u8>>, until: Instant) -> Vec<u8> {
    let mut bytes = Vec::new();
    while let Ok(piece) = said.recv_timeout(until.saturating_duration_since(Instant::now())) {
        bytes.extend(piece);
    }
    bytes
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    #[test]
    fn a_program_is_not_waited_for_longer_than_is_said() {
        let start = Instant::now();
        let error = within(&mut shell("echo here; exec sleep 60"), Duration::from_secs(1)).unwrap_err();
        assert_eq!((error.kind(), error.to_string().as_str()), (ErrorKind::TimedOut, "it did not end within 1 s"));
        assert!(start.elapsed() < Duration::from_secs(20));

        // It ended, and what it started has its output.
        let start = Instant::now();
        let output = within(&mut shell("echo said; echo why >&2; sleep 60 & exit 3"), Duration::from_secs(30)).unwrap();
        assert_eq!((output.status.code(), output.stdout, output.stderr), (Some(3), b"said\n".to_vec(), b"why\n".to_vec()));
        assert!(start.elapsed() < Duration::from_secs(20));
        assert_eq!(within(&mut Command::new("/no/such/program"), Duration::from_secs(1)).unwrap_err().kind(), ErrorKind::NotFound);
    }

    #[test]
    fn a_program_that_says_much_ends_and_is_kept_in_part() {
        let output = within(&mut shell("head -c 3000000 /dev/zero; read line; echo $?"), Duration::from_secs(60)).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), SAID);
    }
}
