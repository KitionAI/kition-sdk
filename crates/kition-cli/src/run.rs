//! Asking another program something, and waiting for it no longer than is said: a program found on
//! the PATH, or that an app left somewhere, may never end.

use std::io::{Error, ErrorKind, Read};
#[cfg(windows)]
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

#[cfg(unix)]
use rustix::process::Pid;

/// The most that a program may say on each of its outputs.
const SAID: usize = 1024 * 1024;

/// Runs `command`, which gets no input, and answers how it ended and all that it said. Its end and what it
/// says are waited for within `limit` ([`ErrorKind::TimedOut`]): one that has not ended is stopped with all
/// it started, so nothing is done any more once this said that it failed. One that left another program running
/// with its outputs open may not have said all; that one is stopped too, except on Windows, which does not tell
/// whose it was. An answer that cannot be read whole, for it is too long or its output fails, is an error too,
/// never a part of it.
///
/// On Unix the program is apart from this one's terminal, so Ctrl+C there ends this program alone: one that
/// must not leave it running calls [`stop_all`] before it ends.
pub fn within(command: &mut Command, limit: Duration) -> std::io::Result<Output> {
    let until = Instant::now() + limit;
    let mut child = start(command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()))?;
    let said = [child.stdout.take().map(heard), child.stderr.take().map(heard)];
    loop {
        match has_ended(&mut child) {
            Ok(true) => break,
            Ok(false) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            ended => {
                stop_with_its_own(&child);
                let _ = child.kill();
                let_go(&child);
                let _ = child.wait();
                ended?;
                return Err(late(limit, "it did not end"));
            }
        }
    }
    let [stdout, stderr] = said.map(|said| {
        let Some(said) = said else { return Ok(Vec::new()) };
        said.recv_timeout(until.saturating_duration_since(Instant::now())).unwrap_or_else(|_| {
            #[cfg(unix)]
            stop_with_its_own(&child);
            Err(late(limit, "it ended, and what it says did not"))
        })
    });
    let_go(&child);
    let status = child.wait()?;
    Ok(Output { status, stdout: stdout?, stderr: stderr? })
}

/// Starts the program of `command` apart from this one's, in a process group that all it starts is in, which
/// [`stop_all`] stops until [`let_go`] is told of it.
#[cfg(unix)]
fn start(command: &mut Command) -> std::io::Result<Child> {
    let mut started = started();
    let child = std::os::unix::process::CommandExt::process_group(command, 0).spawn()?;
    started.push(Pid::from_child(&child));
    Ok(child)
}
#[cfg(not(unix))]
fn start(command: &mut Command) -> std::io::Result<Child> {
    command.spawn()
}

/// `child` is about to be waited for: its number, and its process group's, may be another program's then.
#[cfg(unix)]
fn let_go(child: &Child) {
    started().retain(|group| *group != Pid::from_child(child));
}
#[cfg(not(unix))]
fn let_go(_: &Child) {}

/// The process groups of the programs that [`within`] waits for.
#[cfg(unix)]
fn started() -> std::sync::MutexGuard<'static, Vec<Pid>> {
    static STARTED: std::sync::Mutex<Vec<Pid>> = std::sync::Mutex::new(Vec::new());
    STARTED.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Stops every program that [`within`] waits for, with all it started, and has it start no other. For a
/// program that is about to end: whoever waits in [`within`] waits for good. On Windows Ctrl+C in a terminal
/// reaches them all by itself.
#[cfg(unix)]
pub fn stop_all() {
    let started = started();
    for group in started.iter() {
        let _ = rustix::process::kill_process_group(*group, rustix::process::Signal::KILL);
    }
    std::mem::forget(started);
}

/// Whether `child` has ended. Its number stays its own, and its process group's, until it is waited for: what
/// it started can be stopped after it, and never another program that got the number.
#[cfg(unix)]
fn has_ended(child: &mut Child) -> std::io::Result<bool> {
    use rustix::process::{WaitId, WaitIdOptions, waitid};
    let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
    Ok(waitid(WaitId::Pid(Pid::from_child(child)), options)?.is_some())
}
#[cfg(not(unix))]
fn has_ended(child: &mut Child) -> std::io::Result<bool> {
    child.try_wait().map(|ended| ended.is_some())
}

/// Stops `child` and the programs it started: its process group, which is there as long as one of them runs.
#[cfg(unix)]
fn stop_with_its_own(child: &Child) {
    let _ = rustix::process::kill_process_group(Pid::from_child(child), rustix::process::Signal::KILL);
}
/// Stops `child`, which runs, and the programs it started: npm's `claude.cmd` is a `cmd.exe` that starts node.
#[cfg(windows)]
fn stop_with_its_own(child: &Child) {
    let system = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
    let mut kill = Command::new(system.join("System32").join("taskkill.exe"));
    kill.args(["/T", "/F", "/PID", &child.id().to_string()]);
    let Ok(mut kill) = kill.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else { return };
    let start = Instant::now();
    while matches!(kill.try_wait(), Ok(None)) {
        if start.elapsed() > Duration::from_secs(10) {
            let _ = kill.kill();
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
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

    /// A program that a wrapper started does not go on once this said that it failed.
    #[test]
    fn what_a_program_started_ends_with_it() {
        let dir = tempfile::tempdir().unwrap();
        for left_behind in [false, true] {
            // One of its own: the second round does not read what the first one wrote.
            let file = dir.path().join(format!("pid-{left_behind}"));
            let last = if left_behind { "" } else { "; wait" };
            let error =
                within(shell(&format!("sleep 60 & echo $! > \"$PID_FILE\"{last}")).env("PID_FILE", &file), Duration::from_secs(1)).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::TimedOut);
            let pid = std::fs::read_to_string(&file).unwrap().trim().parse().unwrap();
            let pid = Pid::from_raw(pid).unwrap();
            let start = Instant::now();
            while rustix::process::test_kill_process(pid).is_ok() {
                assert!(start.elapsed() < Duration::from_secs(20), "it goes on (left behind: {left_behind})");
                std::thread::sleep(Duration::from_millis(20));
            }
        }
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    /// npm's `claude.cmd` is a `cmd.exe` that starts node: what that one does ends with it.
    #[test]
    fn what_a_program_started_ends_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let [outer, inner, begun, late] = ["outer.cmd", "inner.cmd", "begun", "late"].map(|name| dir.path().join(name));
        std::fs::write(&inner, "@echo begun>\"%BEGUN%\"\r\n@ping -n 8 127.0.0.1 >nul\r\n@echo late>\"%LATE%\"\r\n").unwrap();
        std::fs::write(&outer, "@cmd /C \"%INNER%\"\r\n").unwrap();
        let start = Instant::now();
        let mut command = Command::new(&outer);
        let error = within(command.env("INNER", &inner).env("BEGUN", &begun).env("LATE", &late), Duration::from_secs(3)).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::TimedOut);
        assert!(begun.exists(), "the inner one did not begin");
        std::thread::sleep(Duration::from_secs(12).saturating_sub(start.elapsed()));
        assert!(!late.exists(), "it went on");
    }
}
