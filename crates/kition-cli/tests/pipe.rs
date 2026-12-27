//! A pipe where a plain file is expected. In a program of its own: the pipe is made by another program, which has
//! a copy of every file this one holds while it starts, and so a lock that a test beside it has given back.
#![cfg(unix)]

use kition_cli::home::Home;
use kition_cli::store::Store;

/// A pipe where a program keeps a file is not waited for: the kit's lock, and an index a person names.
#[test]
fn a_pipe_in_a_files_place_holds_up_nobody() {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::at(dir.path().join("home"));
    std::fs::create_dir_all(home.locks()).unwrap();
    let (lock, index) = (home.locks().join("fake.lock"), dir.path().join("index.json"));
    for pipe in [&lock, &index] {
        assert!(std::process::Command::new("mkfifo").arg(pipe).status().unwrap().success());
    }
    let (ended, waits) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // Whether a pipe can be locked is the system's to say.
        let _ = Store::new(home).hold("fake", &mut || {});
        let _ = ended.send(kition_cli::fetch::read_text(&index.display().to_string(), 1024));
    });
    let read = waits.recv_timeout(std::time::Duration::from_secs(20)).expect("it waits for a writer");
    assert!(read.unwrap_err().contains("it is not a plain file"));
}
