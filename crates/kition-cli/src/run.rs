//! Asking another program something, and waiting for it no longer than is said: a program found on
//! the PATH, or that an app left somewhere, may never end.

use std::io::{Error, ErrorKind, Read};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

/// The most that a program may say on each of its outputs.
const SAID: usize = 1024 * 1024;

/// Runs `command`, which gets no input, and answers how it ended and all that it said. Its end and what it
/// says are waited for within `limit` ([`ErrorKind::TimedOut`]): one that has not ended is stopped, and one
/// that left another program running with its outputs open may not have said all. An answer that cannot be
/// read whole, for it is too long or its output fails, is an error too, never a part of it.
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
                return Err(late(limit, "it did not end"));
            }
        }
    };
    let [stdout, stderr] = said.map(|said| {
        let Some(said) = said else { return Ok(Vec::new()) };
        said.recv_timeout(until.saturating_duration_since(Instant::now())).unwrap_or_else(|_| Err(late(limit, "it ended, and what it says did not")))
    });
    Ok(Output { status, stdout: stdout?, stderr: stderr? })
}

fn late(limit: Duration, what: &str) -> Error {
    Error::new(ErrorKind::TimedOut, format!("{what} within {} s", limit.as_secs()))
}

/// All that `output` says, once it ended. What is over [`SAID`] is read too, so that the program is never
/// kept from ending.
fn heard(mut output: impl Read + Send + 'static) -> Receiver<std::io::Result<Vec<u8>>> {
    let (send, said) = channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let read = output.by_ref().take(SAID as u64 + 1).read_to_end(&mut kept);
        let whole = read.and_then(|_| if kept.len() > SAID { Err(Error::other("it says more than 1 MB")) } else { Ok(kept) });
        let too_long = whole.is_err();
        let _ = send.send(whole);
        if too_long {
            let _ = std::io::copy(&mut output, &mut std::io::sink());
        }
    });
    said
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
        // It ended, and what it started has its output and may say more.
        let error = within(&mut shell("echo said; sleep 60 &"), Duration::from_secs(1)).unwrap_err();
        assert_eq!((error.kind(), error.to_string().as_str()), (ErrorKind::TimedOut, "it ended, and what it says did not within 1 s"));
        assert!(start.elapsed() < Duration::from_secs(20));
        assert_eq!(within(&mut Command::new("/no/such/program"), Duration::from_secs(1)).unwrap_err().kind(), ErrorKind::NotFound);
    }

    /// A wrapper that ends before the program that does the work: what that one says is waited for.
    #[test]
    fn all_that_a_program_says_is_its_answer() {
        let output = within(&mut shell("(sleep 2; echo late; echo why >&2) & exit 3"), Duration::from_secs(60)).unwrap();
        assert_eq!((output.status.code(), output.stdout, output.stderr), (Some(3), b"late\n".to_vec(), b"why\n".to_vec()));
    }

    #[test]
    fn a_program_that_says_too_much_ends_and_is_an_error() {
        let start = Instant::now();
        let much = |bytes: usize| within(&mut shell(&format!("head -c {bytes} /dev/zero; read line; echo >&2 $?")), Duration::from_secs(60));
        let whole = much(SAID).unwrap();
        assert_eq!((whole.stdout.len(), whole.stderr), (SAID, b"1\n".to_vec()));
        assert_eq!(much(3 * SAID).unwrap_err().to_string(), "it says more than 1 MB");
        assert!(start.elapsed() < Duration::from_secs(60), "it was not kept from ending");
    }
}
