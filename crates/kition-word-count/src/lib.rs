//! How many words a text has, counted one way by every kit that shows or stores the number.
//!
//! The count is the one Chinese writing is measured by: **words = East Asian characters + words of
//! other text**.
//!
//! - Each East Asian character is one: Chinese characters, kana, Hangul syllables, their
//!   punctuation (`，` `。` `《`) and full-width letters and digits.
//! - So is each pictograph: arrows, geometric shapes, dingbats, emoji.
//! - Other text is cut at spaces and at those characters, and each piece is one, whatever is in it:
//!   `hello,world` is 1, `a - b` is 3, `你好, world!` is 4.
//! - Symbols that Chinese and Latin text share (`×`, `…`, `—`, `“`) are other text, unless the
//!   document marks them as East Asian ([`WordCounter::push_east_asian`], `w:hint="eastAsia"` of a
//!   DOCX run): then each is one. Letters and digits (`α`, `①`) stay other text when marked.
//!
//! [`count_words`] counts a plain text. A [`WordCounter`] counts a text given in pieces, as the runs
//! of a paragraph are: a word that goes on in the next piece is one word.
//!
//! ```
//! use kition_word_count::{WordCounter, count_words};
//!
//! assert_eq!(count_words("你好，世界。"), 6);
//! assert_eq!(count_words("Kition是一个 word processor"), 6);
//!
//! let mut counter = WordCounter::new();
//! counter.push("Hel");
//! counter.push("lo");
//! counter.push_east_asian("……");
//! assert_eq!(counter.words(), 3);
//! ```
//!
//! Which parts of a document are counted (text boxes, notes, headers) is the kit's to say.
#![forbid(unsafe_code)]

/// The words of `text`: see the [crate] for what one is.
pub fn count_words(text: &str) -> usize {
    let mut counter = WordCounter::new();
    counter.push(text);
    counter.words()
}

/// The words of a Markdown source: as [`count_words`], without the pieces that are only ASCII
/// punctuation, which are its marks (`#`, `-`, `**`, `|`, `[ ]`).
pub fn count_markdown_words(text: &str) -> usize {
    let mut counter = WordCounter { marks_count: false, ..WordCounter::new() };
    counter.push(text);
    counter.words()
}

/// Counts the words of a text given in pieces.
#[derive(Clone, Debug)]
pub struct WordCounter {
    words: usize,
    piece: Piece,
    /// The next character belongs to the one before (after a zero-width joiner).
    joined: bool,
    /// Whether a piece of ASCII punctuation alone is a word.
    marks_count: bool,
}

/// The piece of other text the counter is in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Piece {
    None,
    /// Begun, with only ASCII punctuation so far that is not counted.
    Marks,
    Counted,
}

impl Default for WordCounter {
    fn default() -> Self {
        Self::new()
    }
}

impl WordCounter {
    pub fn new() -> Self {
        Self { words: 0, piece: Piece::None, joined: false, marks_count: true }
    }

    /// Counts `text`, which goes on where the last piece ended.
    pub fn push(&mut self, text: &str) {
        for c in text.chars() {
            self.take(c, false);
        }
    }

    /// Counts `text` whose shared symbols the document marks as East Asian: each is a word.
    pub fn push_east_asian(&mut self, text: &str) {
        for c in text.chars() {
            self.take(c, true);
        }
    }

    /// Ends the word: what follows is another one (a new paragraph, the next cell, a picture).
    pub fn end_word(&mut self) {
        self.piece = Piece::None;
        self.joined = false;
    }

    /// The words so far.
    pub fn words(&self) -> usize {
        self.words
    }

    fn take(&mut self, c: char, east_asian: bool) {
        if joins(c) {
            self.joined = c == ZERO_WIDTH_JOINER;
            return;
        }
        let joined = std::mem::take(&mut self.joined);
        if c.is_whitespace() || c == OBJECT {
            self.piece = Piece::None;
        } else if is_east_asian(c) || is_pictograph(c) || (east_asian && is_shared_symbol(c)) {
            self.piece = Piece::None;
            if !joined {
                self.words = self.words.saturating_add(1);
            }
        } else if self.piece != Piece::Counted {
            if self.marks_count || !c.is_ascii_punctuation() {
                self.words = self.words.saturating_add(1);
                self.piece = Piece::Counted;
            } else {
                self.piece = Piece::Marks;
            }
        }
    }
}

const ZERO_WIDTH_JOINER: char = '\u{200D}';

/// Where an object (a picture, an equation) stands in a text.
const OBJECT: char = '\u{FFFC}';

/// Characters that show nothing themselves or only change the one before: zero-width and direction
/// characters, the soft hyphen, variation selectors, voiced sound marks that combine, emoji skin
/// tones.
fn joins(c: char) -> bool {
    matches!(c,
        '\u{AD}'
        | '\u{200B}'..='\u{200F}' // the zero-width joiner too
        | '\u{202A}'..='\u{202E}'
        | '\u{2060}'..='\u{2064}'
        | '\u{FEFF}'
        | '\u{FE00}'..='\u{FE0F}'
        | '\u{3099}'
        | '\u{309A}'
        | '\u{1F3FB}'..='\u{1F3FF}'
        | '\u{E0100}'..='\u{E01EF}'
    )
}

/// Whether `c` is East Asian wherever it stands: a Chinese character, kana, bopomofo, a Hangul
/// syllable, their punctuation, or a full-width or half-width form.
fn is_east_asian(c: char) -> bool {
    matches!(u32::from(c),
        0x2E80..=0x2FFF // radicals, description characters
        | 0x3001..=0x4DBF // CJK punctuation, kana, bopomofo, letters in circles, units, extension A
        | 0x4E00..=0x9FFF // CJK unified ideographs
        | 0xA000..=0xA4CF // Yi
        | 0xAC00..=0xD7A3 // Hangul syllables
        | 0xF900..=0xFAFF // CJK compatibility ideographs
        | 0xFE10..=0xFE1F | 0xFE30..=0xFE6F // vertical and small forms
        | 0xFF01..=0xFFEE // full-width and half-width forms
        | 0x20000..=0x3FFFD // CJK extensions B and later
    )
}

/// Whether `c` is a symbol a document can mark as East Asian: any but ASCII and the Latin-1 signs
/// whose font the mark does not change (ECMA-376 `w:hint`).
fn is_shared_symbol(c: char) -> bool {
    !c.is_ascii() && !c.is_alphanumeric() && !matches!(c, '¢' | '£' | '¥' | '¦' | '©' | '«' | '¬' | '®' | '»')
}

/// Arrows, technical signs, shapes, miscellaneous symbols, dingbats and emoji.
fn is_pictograph(c: char) -> bool {
    matches!(u32::from(c), 0x2190..=0x21FF | 0x2300..=0x23FF | 0x2580..=0x2775 | 0x2794..=0x27BF | 0x2B00..=0x2BFF | 0x1F000..=0x1F1E5 | 0x1F200..=0x1FAFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn marked(text: &str) -> usize {
        let mut counter = WordCounter::new();
        counter.push_east_asian(text);
        counter.words()
    }

    #[test]
    fn east_asian_characters_and_their_punctuation_are_a_word_each() {
        for (text, words) in [
            ("你好，世界。", 6),
            ("、。《》", 4),
            ("ひらがなカタカナ", 8),
            ("ｱｲｳ", 3),
            ("안녕하세요 세계", 7),
            ("ＡＢＣ１２３", 6),
            ("￥＝", 2),
            ("𠀀𠀁", 2),
        ] {
            assert_eq!(count_words(text), words, "{text}");
        }
    }

    #[test]
    fn other_text_is_cut_at_spaces_and_at_east_asian_characters() {
        for (text, words) in [
            ("", 0),
            (" \n\t\u{3000}\u{a0}", 0),
            ("hello, world", 2),
            ("hello,world", 1),
            ("a - b", 3),
            ("3.14 50%", 2),
            ("20℃ 5%", 2),
            ("a\u{a0}b", 2),
            ("a\u{3000}b", 2),
            ("按Esc取消", 4),
            ("2026年12月", 4),
            ("你好, world!", 4),
            ("你好(ok)吗", 4),
            ("a\u{FFFC}b", 2),
        ] {
            assert_eq!(count_words(text), words, "{text}");
        }
    }

    #[test]
    fn shared_symbols_are_a_word_each_only_when_marked() {
        for (text, plain, east_asian) in [
            ("×××", 1, 3),
            ("……——", 1, 4),
            ("ab×cd", 1, 3),
            ("“ab”", 1, 3),
            ("§5 ±3", 2, 4),
            ("“你好”", 4, 4),
            ("①②③", 1, 1),
            ("ⅣⅣ", 1, 1),
            ("αβ γ", 2, 2),
            ("é1é", 1, 1),
            ("a-b, c.", 2, 2),
            ("£5 ¥6", 2, 2),
            ("\u{FEFF}\u{200B}\u{200E}", 0, 0),
        ] {
            assert_eq!((count_words(text), marked(text)), (plain, east_asian), "{text}");
        }
    }

    #[test]
    fn a_pictograph_is_a_word_with_all_that_is_joined_to_it() {
        for (text, words) in [("→→→", 3), ("★★★", 3), ("■□", 2), ("✓", 1), ("😀😀", 2), ("👍🏽", 1), ("👨‍👩‍👧", 1), ("❤️", 1), ("🇨🇳", 1)]
        {
            assert_eq!(count_words(text), words, "{text}");
        }
    }

    #[test]
    fn a_word_goes_on_in_the_next_piece_until_it_is_ended() {
        let mut counter = WordCounter::new();
        counter.push("Hel");
        counter.push("");
        counter.push("lo");
        assert_eq!(counter.words(), 1);
        counter.end_word();
        counter.push("world");
        assert_eq!(counter.words(), 2);
        counter.push_east_asian("…");
        counter.push("x");
        assert_eq!(counter.words(), 4);
    }

    #[test]
    fn markdown_marks_are_no_words() {
        for (text, words) in [
            ("# Plan\n\n- [ ] book the room\n", 4),
            ("| a | b |\n| - | - |\n", 2),
            ("我**很**好，对。", 6),
            ("---\n\n> 引用\n", 2),
            ("[链接](https://kition.ai)", 3),
            ("**bold** and `code`", 3),
            ("a × b", 3),
        ] {
            assert_eq!(count_markdown_words(text), words, "{text}");
        }
    }
}
