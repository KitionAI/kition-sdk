use std::process::ExitCode;

use kition_kits::{KitManager, tools::media};
use serde_json::{Map, json};

use super::{Args, asks_help, help, kit};

pub fn run(args: &[String]) -> ExitCode {
    if asks_help(args) {
        return help::print(&["media"]);
    }
    let args = match Args::parse(args, &[], &["--output", "--params"]) {
        Ok(args) => args,
        Err(message) => return help::mistake(&["media"], message),
    };
    let [command, file] = args.words.as_slice() else {
        return help::mistake(&["media"], "give a media operation and source FILE");
    };
    let params: Map<String, serde_json::Value> = match serde_json::from_str(args.value("--params").unwrap_or("{}")) {
        Ok(params) => params,
        Err(error) => return help::mistake(&["media"], format!("--params needs a JSON object: {error}")),
    };
    if matches!(
        command.as_str(),
        "composite" | "dsp" | "wave" | "master" | "mix" | "black" | "levels" | "cut" | "sheet" | "assemble" | "encode-frames" | "samples"
    ) {
        return match super::media_native::run(command, file, args.value("--output"), serde_json::Value::Object(params)) {
            Ok(answer) => {
                if matches!(command.as_str(), "samples" | "dsp" | "composite") && args.value("--output") == Some("-") {
                    eprintln!("{answer}");
                } else {
                    println!("{answer}");
                }
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("kition media: {e}");
                ExitCode::FAILURE
            }
        };
    }
    let input = json!({"command":command,"file":file,"output":args.value("--output"),"params":params});
    let result = kit::store().and_then(|store| {
        let kits = KitManager::new(None, kition_cli::supply::installed(&store)).with_resources(super::resources::of(&store).fetches().clone());
        let rt = kition_kits::runtime().map_err(|e| e.to_string())?;
        rt.block_on(media::local(&kits, &input)).map_err(|error| error.message)
    });
    match result {
        Ok(answer) => {
            println!("{}", answer.output);
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("kition media: {error}");
            ExitCode::FAILURE
        }
    }
}
