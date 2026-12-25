//! Writes the descriptions of the font files a kit ships (`kition_fontbook::packaged`), as Rust:
//!
//! ```sh
//! # kition-fonts' own (crates/kition-fontbook/src/kition_fonts.rs):
//! cargo run -p kition-fontbook --example catalogue -- ../kition-fonts/fonts/manifest.txt
//! # a kit's own files:
//! cargo run -p kition-fontbook --example catalogue -- assets/fonts/*/*.ttf
//! ```
//!
//! A file is named by its path below the folder `fonts`: the folder of its group, and its name.
use std::path::{Path, PathBuf};

use kition_fontbook::packaged::{Description, describe};

/// The files to describe: those a kition-fonts manifest lists, or `argument` itself.
fn files(argument: &str) -> Result<Vec<PathBuf>, String> {
    let path = Path::new(argument);
    if path.extension().is_none_or(|extension| extension != "txt") {
        return Ok(vec![path.to_owned()]);
    }
    let root = path.parent().and_then(Path::parent).ok_or("a manifest is fonts/manifest.txt of a kition-fonts checkout")?;
    let text = std::fs::read_to_string(path).map_err(|error| format!("{argument}: {error}"))?;
    let lines = text.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#'));
    lines.map(|line| line.split(" | ").nth(2).map(|file| root.join(file)).ok_or_else(|| format!("a manifest line without a file: {line}"))).collect()
}

/// `NotoSansArabic-Variable.ttf` as a constant's name: `NOTO_SANS_ARABIC_VARIABLE`.
fn constant(file: &str) -> String {
    let file = file.rsplit_once('/').map_or(file, |(_, name)| name);
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let mut name = String::new();
    let mut before = ' ';
    let letters: Vec<char> = stem.chars().collect();
    for (at, c) in letters.iter().enumerate() {
        let next_is_small = letters.get(at + 1).is_some_and(char::is_ascii_lowercase);
        if !c.is_ascii_alphanumeric() || (c.is_ascii_uppercase() && (before.is_ascii_lowercase() || (before.is_ascii_uppercase() && next_is_small))) {
            name.push('_');
        }
        if c.is_ascii_alphanumeric() {
            name.push(c.to_ascii_uppercase());
        }
        before = *c;
    }
    name
}

/// The path of a file below the folder `fonts` it is in: `inter/Inter-Variable.ttf`.
fn name(path: &Path) -> Option<String> {
    let parts: Vec<&str> = path.iter().map(|part| part.to_str()).collect::<Option<_>>()?;
    let fonts = parts.iter().rposition(|part| *part == "fonts")?;
    match parts.get(fonts + 1..)? {
        [group, file] => Some(format!("{group}/{file}")),
        _ => None,
    }
}

fn print(font: &Description) {
    println!("pub static {}: PackagedFont = PackagedFont {{", constant(&font.file));
    println!("    file: {:?},", font.file);
    println!("    size: {},", font.size);
    println!("    family: {:?},", font.family);
    println!("    legacy_family: {:?},", font.legacy_family);
    println!("    style: {:?},", font.style);
    println!("    names: &{:?},", font.names);
    println!("    weight: {},", font.weight);
    println!("    weights: {:?},", font.weights);
    println!("    instances: &{:?},", font.instances);
    println!("    italic: {},", font.italic);
    println!("    other_width: {},", font.other_width);
    println!("    full_width: {:?},", font.full_width);
    let ranges: Vec<String> = font.characters.iter().map(|(first, last)| format!("({first:#x}, {last:#x})")).collect();
    println!("    characters: &[");
    for line in ranges.chunks(8) {
        println!("        {},", line.join(", "));
    }
    println!("    ],\n}};\n");
}

fn main() -> Result<(), String> {
    let mut described = Vec::new();
    for argument in std::env::args().skip(1) {
        for path in files(&argument)? {
            let data = std::fs::read(&path).map_err(|error| format!("{}: {error}", path.display()))?;
            let file = name(&path).ok_or_else(|| format!("{}: a font is fonts/<group>/<file>", path.display()))?;
            described.push(describe(&file, &data).ok_or_else(|| format!("{}: not a font with a family and outlines", path.display()))?);
        }
    }
    println!("// Written by `cargo run -p kition-fontbook --example catalogue`; not edited by hand.\n");
    for font in &described {
        print(font);
    }
    println!("/// Every font above.");
    println!("pub static ALL: &[&PackagedFont] = &[");
    for font in &described {
        println!("    &{},", constant(&font.file));
    }
    println!("];");
    Ok(())
}
