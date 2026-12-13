use serde_json::Value;
use std::{fs, process::Command};

#[test]
fn frame_pipe_and_assembly_work_without_an_editor_or_external_executables() {
    let dir = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_kition"))
            .current_dir(dir.path())
            .env("PATH", "")
            .env("KITION_HOME", dir.path())
            .arg("media")
            .args(args)
            .output()
            .unwrap()
    };
    let encode = ["encode-frames", "frame.rgb", "--params", r#"{"size":[32,32],"frames":1,"fps":30,"pixelFormat":"rgb24"}"#, "--output", "part.mp4"];
    let input = dir.path().join("frame.rgb");
    fs::write(&input, [10; 10]).unwrap();
    assert!(!run(&encode).status.success());
    assert!(!dir.path().join("part.mp4").exists());
    fs::write(&input, [100; 32 * 32 * 3]).unwrap();
    let output = run(&encode);
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let video = dir.path().join("part.mp4");
    let bytes = fs::read(&video).unwrap();
    assert!(!run(&encode).status.success());
    assert_eq!(bytes, fs::read(video).unwrap());
    assert!(!run(&["assemble", "part.mp4", "--output", "lost.mp4"]).status.success());
    assert!(!dir.path().join("lost.mp4").exists());
    let join = run(&["assemble", "part.mp4", "--params", r#"{"files":["part.mp4"],"silent":true}"#, "--output", "both.mp4"]);
    assert!(join.status.success(), "{}", String::from_utf8_lossy(&join.stderr));
    let raw = run(&["samples", "both.mp4", "--params", r#"{"format":"rgba"}"#, "--output", "-"]);
    assert!(raw.status.success(), "{}", String::from_utf8_lossy(&raw.stderr));
    assert_eq!(raw.stdout.len(), 32 * 32 * 4 * 2);
    assert_eq!(serde_json::from_slice::<Value>(&raw.stderr).unwrap()["frames"], 2);
}
