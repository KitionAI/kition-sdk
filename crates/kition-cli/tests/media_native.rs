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

#[test]
fn finish_a_stereo_mix_with_an_empty_path() {
    let dir = tempfile::tempdir().unwrap();
    let pcm: Vec<u8> = (0..48000).flat_map(|i| ((i as f32 * 0.04).sin() * 0.1).to_le_bytes().repeat(2)).collect();
    fs::write(dir.path().join("input.f32"), pcm).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_kition"))
        .current_dir(dir.path())
        .env("PATH", "")
        .env("KITION_HOME", dir.path())
        .args([
            "media",
            "master",
            "input.f32",
            "--params",
            r#"{"sampleRate":48000,"channels":2,"targetLufs":-16,"peakDbtp":-1.5}"#,
            "--output",
            "mix.wav",
        ])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let report: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["frames"], 48000);
    assert!((report["integratedLufs"].as_f64().unwrap() + 16.).abs() < 0.1);
    assert_eq!(fs::read(dir.path().join("mix.wav")).unwrap().len(), 44 + 48000 * 6);
}

#[test]
fn native_mix_and_black_reports_with_no_helpers() {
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
    let recipe = dir.path().join("plan.json");
    let pcm: Vec<u8> = (0..8000).flat_map(|i| (0.3 * (i as f32 * 0.4).sin()).to_le_bytes()).collect();
    fs::write(dir.path().join("tone.f32"), pcm).unwrap();
    let params = r#"{"sampleRate":8000,"channels":1}"#;
    assert!(run(&["master", "tone.f32", "--params", params, "--output", "tone.wav"]).status.success());
    let mix = [
        "mix",
        "plan.json",
        "--params",
        r#"{"sampleRate":8000,"channels":2,"compressor":true,"eq":[1000,1,2],"highpass":75}"#,
        "--output",
        "mix.wav",
    ];
    for plan in [
        r#"{"duration":1,"cues":[{"file":"tone.wav","rate":0}]}"#,
        r#"{"duration":1,"cues":[{"file":"tone.wav","offset":2}]}"#,
        r#"{"duration":1,"cues":[{"file":"tone.wav","dips":[[0.5,0,0.3]]}]}"#,
        r#"{"duration":1,"cues":[{"file":"tone.wav","envelope":[[1,1],[0,1]]}]}"#,
    ] {
        fs::write(&recipe, plan).unwrap();
        assert!(!run(&mix).status.success());
        assert!(!dir.path().join("mix.wav").exists());
    }
    fs::write(&recipe, r#"{"duration":0.5,"cues":[{"file":"tone.wav","fadeIn":0.01,"rate":1.25}]}"#).unwrap();
    let out = run(&mix);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let report: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["frames"], 4000);
    assert!(report["integratedLufs"].as_f64().unwrap() > -30.);
    assert!(!run(&mix).status.success());
    fs::write(dir.path().join("black.rgb"), [0; 32 * 32 * 3]).unwrap();
    assert!(
        run(&["encode-frames", "black.rgb", "--params", r#"{"size":[32,32],"frames":1,"fps":10,"pixelFormat":"rgb24"}"#, "--output", "b.mp4"])
            .status
            .success()
    );
    let out = run(&["black", "b.mp4", "--params", r#"{"seconds":0.1,"threshold":0.06}"#]);
    assert!(out.status.success());
    assert_eq!(serde_json::from_slice::<Vec<[f64; 2]>>(&out.stdout).unwrap(), vec![[0., 0.1]]);
}

#[test]
fn frame_ranges_and_review_images_use_the_cli_with_no_external_commands() {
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
    fs::write(dir.path().join("frames.rgb"), [64; 32 * 32 * 3 * 3]).unwrap();
    assert!(
        run(&["encode-frames", "frames.rgb", "--params", r#"{"size":[32,32],"frames":3,"fps":30,"pixelFormat":"rgb24"}"#, "--output", "in.mp4"])
            .status
            .success()
    );
    let cover = ["sheet", "in.mp4", "--params", r#"{"cols":1,"rows":1,"frames":[1]}"#, "--output", "still.png"];
    assert!(run(&cover).status.success());
    assert!(!run(&cover).status.success());
    assert!(fs::read(dir.path().join("still.png")).unwrap().starts_with(b"\x89PNG"));
    let bad = ["cut", "in.mp4", "--params", r#"{"sections":[[2,2]]}"#, "--output", "out.mp4"];
    assert!(!run(&bad).status.success());
    assert!(!dir.path().join("out.mp4").exists());
    let result = run(&[
        "cut",
        "in.mp4",
        "--params",
        r#"{"sections":[[1,2],[0,1]],"intro":{"file":"still.png","frames":2,"fadeIn":1}}"#,
        "--output",
        "out.mp4",
    ]);
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    assert_eq!(serde_json::from_slice::<Value>(&result.stdout).unwrap()["frames"], 5);
    let pcm: Vec<u8> = (0..8000).flat_map(|i| ((i as f32 * 0.05).sin() * 0.1).to_le_bytes()).collect();
    fs::write(dir.path().join("mix.f32"), pcm).unwrap();
    let out = run(&["master", "mix.f32", "--params", r#"{"sampleRate":8000,"channels":1}"#, "--output", "mix.wav"]);
    assert!(out.status.success());
    let levels = run(&["levels", "mix.wav"]);
    assert!(levels.status.success());
    let report: Value = serde_json::from_slice(&levels.stdout).unwrap();
    assert_eq!(report["frames"], 8000);
    assert!(report["integratedLufs"].as_f64().unwrap().is_finite());
    assert!(report["truePeakDbtp"].as_f64().unwrap() < -19.);
}

#[test]
fn offline_signals_and_float_wave_without_external_executables() {
    use std::{io::Write, process::Stdio};
    let dir = tempfile::tempdir().unwrap();
    let pipe = |cmd: &str, options: &str, samples: &[f64], dest: &str| {
        let mut run = Command::new(env!("CARGO_BIN_EXE_kition"))
            .current_dir(dir.path())
            .env("PATH", "")
            .env("KITION_HOME", dir.path())
            .args(["media", cmd, "-", "--params", options, "--output", dest])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = run.stdin.take().unwrap();
        for x in samples {
            stdin.write_all(&x.to_le_bytes()).unwrap();
        }
        drop(stdin);
        run.wait_with_output().unwrap()
    };
    let corr = pipe("dsp", r#"{"operation":"correlate","kernel":2,"valid":true}"#, &[0., 1., 2., 0., 1., 2.], "-");
    assert!(corr.status.success(), "{}", String::from_utf8_lossy(&corr.stderr));
    assert_eq!(corr.stdout, [2f64, 5., 2.].into_iter().flat_map(f64::to_le_bytes).collect::<Vec<_>>());
    assert!(!pipe("dsp", r#"{"operation":"convolve","kernel":3}"#, &[1., 2.], "-").status.success());
    assert!(!pipe("dsp", r#"{"operation":"rms","frame":1024,"hop":0}"#, &[1.], "-").status.success());
    let options = r#"{"channels":1,"sampleRate":24000,"bits":32}"#;
    let wav = pipe("wave", options, &[1.5, -0.25], "bus.wav");
    assert!(wav.status.success(), "{}", String::from_utf8_lossy(&wav.stderr));
    let bytes = fs::read(dir.path().join("bus.wav")).unwrap();
    assert_eq!(&bytes[20..22], &3u16.to_le_bytes());
    assert_eq!(&bytes[44..48], &1.5f32.to_le_bytes());
    assert!(!pipe("wave", options, &[f64::NAN], "bad.wav").status.success());
    assert!(!dir.path().join("bad.wav").exists());
}
