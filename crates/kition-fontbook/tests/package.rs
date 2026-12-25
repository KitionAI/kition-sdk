//! The fonts of a kit's package: picked as if they were all in memory, read when a text needs them
//! (engine contract E9c).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use kition_fontbook::packaged::describe;
use kition_fontbook::testing::{TestFont, collection};
use kition_fontbook::{Fontbook, PackagedFont, kition_fonts};

fn leak<T>(value: T) -> &'static T {
    Box::leak(Box::new(value))
}

/// The description of `font` as the file `file`, as a kit compiles it in.
fn packaged(file: &str, font: &TestFont) -> &'static PackagedFont {
    let about = leak(describe(file, &font.build()).unwrap());
    let names: Vec<&'static str> = about.names.iter().map(String::as_str).collect();
    let instances: Vec<(&'static str, u16)> = about.instances.iter().map(|(style, weight)| (style.as_str(), *weight)).collect();
    let font = leak(PackagedFont {
        file: &about.file,
        size: about.size,
        family: &about.family,
        legacy_family: &about.legacy_family,
        style: &about.style,
        names: names.leak(),
        weight: about.weight,
        weights: about.weights,
        instances: instances.leak(),
        italic: about.italic,
        other_width: about.other_width,
        full_width: about.full_width,
        characters: &about.characters,
    });
    assert_eq!(*about, *font);
    font
}

/// A kit's package: a Latin family of two styles, a Chinese font, and one with both scripts.
fn fonts() -> Vec<(&'static str, TestFont)> {
    vec![
        ("Sans-Regular.ttf", TestFont::new("Sans").chars("AB")),
        ("Sans-Bold.ttf", TestFont::new("Sans").style("Bold", 700, false).chars("AB")),
        ("Song.ttf", TestFont::new("Song").named("宋体").chars("中文")),
        ("Both.ttf", TestFont::new("Both").chars("A中Ж")),
    ]
}

fn book(fonts: &[(&'static str, TestFont)]) -> Fontbook {
    let book = Fontbook::new();
    let list: Vec<&'static PackagedFont> = fonts.iter().map(|(file, font)| packaged(file, font)).collect();
    book.package(list.leak());
    book
}

fn unpack(book: &Fontbook, file: &str) -> usize {
    let font = fonts().into_iter().find(|(name, _)| *name == file).unwrap().1;
    book.unpack(file, font.build())
}

#[test]
fn only_the_file_a_text_needs_is_wanted() {
    let book = book(&fonts());
    assert!(book.wanted().is_empty(), "nothing is read before a text needs it");
    assert!(book.has("sans") && book.has("宋体") && !book.has("Other"));
    assert!(book.wanted().is_empty(), "asking whether the kit has a family reads nothing");

    assert!(book.find("Sans", 400, false).is_none());
    assert_eq!(book.wanted(), ["Sans-Regular.ttf"]);
    assert_eq!(unpack(&book, "Sans-Regular.ttf"), 1);
    assert_eq!(book.find("Sans", 400, false).unwrap().face.style(), "Regular");
    assert!(book.wanted().is_empty());

    // The family has a bold face: until it is here, bold text is drawn from the regular one.
    assert!(book.find("Sans", 700, false).unwrap().embolden);
    assert_eq!(book.wanted(), ["Sans-Bold.ttf"]);
    unpack(&book, "Sans-Bold.ttf");
    let bold = book.find("Sans", 700, false).unwrap();
    assert_eq!((bold.face.style(), bold.embolden), ("Bold", false));
    assert_eq!(unpack(&book, "Sans-Bold.ttf"), 0, "a file is taken once");
}

#[test]
fn a_missing_character_wants_the_first_font_that_has_it_whichever_came_first() {
    let book = book(&fonts());
    unpack(&book, "Both.ttf");
    assert_eq!(book.shipped_for('中').unwrap().family(), "Both", "for the moment");
    assert_eq!(book.wanted(), ["Song.ttf"]);
    unpack(&book, "Song.ttf");
    assert_eq!(book.shipped_for('中').unwrap().family(), "Song");
    assert_eq!(book.shipped_for('Ж').unwrap().family(), "Both");
    assert!(book.shipped_for('ก').is_none() && book.wanted().is_empty(), "no font has it: none is read");
}

/// The rule the whole of E9c rests on: with its files read as they are wanted, a book answers what
/// a book with every font in memory answers.
#[test]
fn a_text_gets_the_face_it_gets_with_every_font_in_memory() {
    let all = book(&fonts());
    for (file, _) in fonts() {
        assert_eq!(unpack(&all, file), 1, "{file}");
    }
    let styles = [(400, false), (700, false), (400, true), (700, true)];
    for characters in ["AB", "中A", "文Ж", "ЖBก"] {
        for family in ["Sans", "宋体", "Both", "Other"] {
            let some = book(&fonts());
            let look = || {
                let found: Vec<_> = styles
                    .iter()
                    .map(|(weight, italic)| {
                        some.find(family, *weight, *italic).map(|found| (format!("{:?}", found.face), found.weight, found.embolden, found.slant))
                    })
                    .collect();
                (found, characters.chars().map(|c| some.shipped_for(c).map(|face| format!("{face:?}"))).collect::<Vec<_>>())
            };
            look();
            let mut read = 0;
            while let Some(file) = some.wanted().first() {
                unpack(&some, file);
                read += 1;
                look();
            }
            let expected: Vec<_> = styles
                .iter()
                .map(|(weight, italic)| {
                    all.find(family, *weight, *italic).map(|found| (format!("{:?}", found.face), found.weight, found.embolden, found.slant))
                })
                .collect();
            let filled: Vec<_> = characters.chars().map(|c| all.shipped_for(c).map(|face| format!("{face:?}"))).collect();
            assert_eq!(look(), (expected, filled), "{family} {characters}: {read} files read");
        }
    }
}

#[test]
fn a_file_that_cannot_be_read_leaves_its_text_to_the_next_font() {
    let book = book(&fonts());
    assert!(book.shipped_for('中').is_none());
    assert_eq!(book.wanted(), ["Song.ttf"]);
    assert_eq!(book.unpack("Song.ttf", Vec::new()), 0);
    assert!(!book.has("Song"));
    assert!(book.shipped_for('中').is_none());
    assert_eq!(book.wanted(), ["Both.ttf"], "not asked for again; the next one is");
    assert_eq!(book.unpack("Elsewhere.ttf", TestFont::new("Elsewhere").build()), 0, "not a file of the package");
}

/// Where files can be read while the engine runs (a headless kit), nothing is asked for.
#[test]
fn a_book_that_can_read_its_files_reads_each_when_a_text_first_needs_it() {
    static READ: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let book = book(&fonts());
    book.read_with(Arc::new(|file| {
        READ.lock().unwrap().push(file.to_owned());
        fonts().into_iter().find(|(name, _)| *name == file && file != "Song.ttf").map(|(_, font)| font.build())
    }));
    assert_eq!(book.find("Sans", 700, false).unwrap().face.style(), "Bold");
    assert_eq!(book.shipped_for('中').unwrap().family(), "Both", "Song.ttf cannot be read: the next font that has it");
    assert!(book.find("Sans", 700, false).is_some() && book.shipped_for('文').is_none());
    assert_eq!(*READ.lock().unwrap(), ["Sans-Bold.ttf", "Song.ttf", "Both.ttf"], "each once");
    assert!(book.wanted().is_empty());
}

#[test]
fn a_font_the_host_lends_is_drawn_with_instead_and_the_kits_own_is_not_read() {
    let book = book(&fonts());
    assert!(book.find("Sans", 400, false).is_none());
    assert_eq!(book.wanted(), ["Sans-Regular.ttf"]);
    book.lend(vec![(TestFont::new("Sans").build(), Vec::new())]);
    assert!(book.wanted().is_empty());
    assert!(book.find("Sans", 400, false).unwrap().face.is_lent());
    assert!(book.wanted().is_empty());
}

#[test]
fn a_font_is_described_as_its_file_says() {
    let font = TestFont::new("Inter").named("英特").weights(200, 650).chars("ABCд中");
    let about = describe("Inter.ttf", &font.build()).unwrap();
    assert_eq!((about.family.as_str(), about.weights), ("Inter", Some((200, 650))));
    assert_eq!(about.names, ["inter", "英特"]);
    let characters: Vec<(u32, u32)> = about.characters.iter().copied().filter(|(first, _)| *first >= 0x41).collect();
    assert!(characters.contains(&(0x434, 0x434)) && characters.contains(&(0x4e2d, 0x4e2d)), "{characters:x?}");
    let font = packaged("Inter.ttf", &font);
    assert!(font.covers('C') && font.covers('中') && !font.covers('丮') && !font.covers('\u{0}'));
    assert!(describe("not.ttf", b"not a font").is_none());
    assert!(describe("two.ttc", &collection(&[TestFont::new("One"), TestFont::new("Two")])).is_none());
}

/// A document keeps the measure of a text typed before the font came, so it has to be the font's own.
#[test]
fn text_takes_the_width_the_font_will_give_it_before_it_came() {
    let korean = TestFont::new("Batang").chars("A가나").advance(940);
    let font = packaged("Batang.ttf", &korean);
    assert_eq!(font.full_width, Some(940));
    let rooms = ['가', '나', 'A', '\u{ffb1}'].map(|c| font.room_for(u32::from(c)));
    assert_eq!(rooms, [940, 940, 500, 500]);
    let latin = packaged("Sans.ttf", &TestFont::new("Sans"));
    assert_eq!((latin.full_width, latin.room_for(0x4e2d)), (None, 1000));
}

/// The descriptions compiled in are those of the files in kition-fonts (`KITION_FONTS_DIR`, or the
/// checkout beside this repository); without one there is nothing to compare with.
#[test]
fn kition_fonts_are_described_as_their_files_are() {
    let root =
        std::env::var_os("KITION_FONTS_DIR").map_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../kition-fonts"), PathBuf::from);
    let Ok(manifest) = std::fs::read_to_string(root.join("fonts/manifest.txt")) else {
        eprintln!("skipped: no kition-fonts checkout at {}", root.display());
        return;
    };
    for font in kition_fonts::ALL {
        let line = manifest.lines().find(|line| line.split(" | ").nth(2).is_some_and(|file| file.ends_with(&format!("/{}", font.file))));
        let path = root.join(line.unwrap_or_else(|| panic!("{} is not in kition-fonts any more", font.file)).split(" | ").nth(2).unwrap());
        assert_eq!(describe(font.file, &std::fs::read(path).unwrap()).unwrap(), **font, "write kition_fonts.rs again (examples/catalogue.rs)");
    }
}
