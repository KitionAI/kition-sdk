//! Which face of a book draws a family's text, and what the book takes in.

use kition_fontbook::testing::{TestFont, collection};
use kition_fontbook::{Family, Fontbook};

fn lend(book: &Fontbook, fonts: &[TestFont]) -> usize {
    book.lend(fonts.iter().map(|font| (font.build(), Vec::new())).collect())
}

fn shipped(font: &TestFont) -> &'static [u8] {
    Box::leak(font.build().into_boxed_slice())
}

#[test]
fn a_family_is_found_by_any_of_its_names_in_any_case() {
    let book = Fontbook::new();
    assert_eq!(lend(&book, &[TestFont::new("SimSun").named("宋体")]), 1);
    for name in ["SimSun", "simsun", " SIMSUN ", "宋体"] {
        assert_eq!(book.find(name, 400, false).unwrap().face.family(), "SimSun", "{name}");
    }
    assert!(book.find("SimHei", 400, false).is_none());
    assert!(book.find("", 400, false).is_none());
}

#[test]
fn the_nearest_style_is_taken_and_what_it_lacks_is_said() {
    let book = Fontbook::new();
    let face = |style: &str, weight, italic| TestFont::new("Song").style(style, weight, italic);
    lend(&book, &[face("Light", 300, false), face("Regular", 400, false), face("Black", 900, false), face("Italic", 400, true)]);
    let found = |weight, italic| {
        let found = book.find("Song", weight, italic).unwrap();
        (found.face.style().to_owned(), found.weight, found.embolden, found.slant)
    };
    assert_eq!(found(400, false), ("Regular".into(), None, false, false));
    assert_eq!(found(700, false), ("Black".into(), None, false, false), "a heavier face is bold enough");
    assert_eq!(found(350, false), ("Light".into(), None, false, false), "of two as near, the lighter for text that is not bold");
    assert_eq!(found(700, true), ("Italic".into(), None, true, false), "the slant comes before the weight");

    let plain = Fontbook::new();
    lend(&plain, &[TestFont::new("Plain")]);
    let found = plain.find("Plain", 700, true).unwrap();
    assert!(found.embolden && found.slant && found.weight.is_none());
}

#[test]
fn a_variable_face_is_set_to_the_weight_asked_for() {
    let book = Fontbook::new();
    lend(&book, &[TestFont::new("Inter").weights(200, 650)]);
    let found = book.find("Inter", 700, false).unwrap();
    assert_eq!((found.face.weights(), found.weight, found.embolden), (Some((200, 650)), Some(650), false));
    assert_eq!(book.find("Inter", 100, false).unwrap().weight, Some(200));
}

#[test]
fn a_lent_face_comes_before_a_shipped_one_of_the_same_name() {
    let book = Fontbook::new();
    assert_eq!(book.ship(&[shipped(&TestFont::new("Carlito").style("Bold", 700, false)), shipped(&TestFont::new("Carlito"))]), 2);
    assert!(!book.find("Carlito", 700, false).unwrap().face.is_lent());
    lend(&book, &[TestFont::new("Carlito")]);
    let found = book.find("Carlito", 700, false).unwrap();
    assert!(found.face.is_lent() && found.embolden, "one family is never drawn half in the host's font and half in the kit's");
}

/// What a document looks like must not depend on what a document opened before it asked for.
#[test]
fn a_lent_face_never_draws_text_that_does_not_name_it() {
    let book = Fontbook::new();
    lend(&book, &[TestFont::new("SimSun").chars("中文")]);
    assert!(book.shipped_for('中').is_none());
    book.ship(&[
        shipped(&TestFont::new("Inter")),
        shipped(&TestFont::new("Droid Sans Fallback").chars("中")),
        shipped(&TestFont::new("Later").chars("中")),
    ]);
    assert_eq!(book.shipped_for('中').unwrap().family(), "Droid Sans Fallback", "the first one shipped that has it");
    assert_eq!(book.shipped_for('A').unwrap().family(), "Inter");
    assert!(book.shipped_for('文').is_none());
}

#[test]
fn a_collection_gives_the_faces_asked_for_and_each_face_once() {
    let book = Fontbook::new();
    let songs = [TestFont::new("Songti SC").named("宋体-简"), TestFont::new("Songti TC"), TestFont::new("Songti SC").style("Bold", 700, false)];
    let file = collection(&songs);
    assert_eq!(book.lend(vec![(file.clone(), vec![0])]), 1);
    assert!(book.find("Songti TC", 400, false).is_none(), "only the face asked for");
    let regular = book.find("宋体-简", 400, false).unwrap().face;

    // The rest of the file later, and the same face again as a file of its own (a host that cut it out).
    assert_eq!(book.lend(vec![(file.clone(), vec![0, 2])]), 1);
    assert_eq!(book.lend(vec![(songs[0].build(), vec![]), (file, vec![])]), 1, "only Songti TC is new");
    assert_eq!(book.find("Songti SC", 400, false).unwrap().face, regular);
    assert_eq!(book.find("Songti SC", 700, false).unwrap().face.index(), 2);
    let data: Vec<_> = book.faces().iter().map(|face| face.data().as_ptr()).collect();
    assert!(data.iter().all(|at| *at == data[0]), "the file is kept once");
    assert_eq!(book.faces().len(), 3);
}

#[test]
fn what_cannot_draw_text_is_not_taken() {
    let book = Fontbook::new();
    let whole = TestFont::new("Song").build();
    let bitmaps = TestFont::new("Bitmaps").without_outlines().build();
    assert_eq!(
        book.lend(vec![(b"not a font".to_vec(), vec![]), (vec![], vec![]), (bitmaps, vec![]), (whole[..whole.len() / 2].to_vec(), vec![])]),
        0
    );
    assert_eq!(book.lend(vec![(whole.clone(), vec![7])]), 0, "a face the file does not have");
    assert_eq!(book.lend(vec![(b"ttcf\0\x01\0\0\xff\xff\xff\xff".to_vec(), vec![])]), 0, "a damaged count of faces");
    assert_eq!(book.lend(vec![(whole, vec![])]), 1);
}

#[test]
fn the_licence_says_whether_a_file_may_carry_a_face() {
    let embeddable = |fs_type| {
        let book = Fontbook::new();
        lend(&book, &[TestFont::new("Song").fs_type(fs_type)]);
        book.find("Song", 400, false).unwrap().face.embeddable()
    };
    assert!(embeddable(0x0000) && embeddable(0x0004) && embeddable(0x0008) && embeddable(0x000A));
    assert!(!embeddable(0x0002), "restricted licence");
    assert!(!embeddable(0x0104) && !embeddable(0x0200), "no subsetting, bitmaps only");
}

#[test]
fn the_host_says_which_families_it_can_lend() {
    let book = Fontbook::new();
    assert!(!book.can_lend("SimSun"));
    book.set_lendable(vec![
        Family { name: "SimSun".into(), local_names: vec!["宋体".into()] },
        Family { name: "Georgia".into(), local_names: Vec::new() },
    ]);
    assert!(book.can_lend("simsun") && book.can_lend("宋体") && book.can_lend(" Georgia"));
    assert!(!book.can_lend("SimHei"));
    assert_eq!(book.lendable().len(), 2);
}
