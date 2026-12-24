//! The faces of a process and which one a family's text is drawn with.

use std::sync::{PoisonError, RwLock};

use crate::Face;
use crate::face::Traits;

/// A family the host can lend: its name, and its name in another language when the font has one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Family {
    pub name: String,
    pub local_name: Option<String>,
}

/// The face text of a family is drawn with, and what the face lacks of the style asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Found {
    pub face: &'static Face,
    /// The weight to set a variable face to; `None` for any other face.
    pub weight: Option<u16>,
    /// Bold was asked for and the family has no bold face: draw the outlines bolder.
    pub embolden: bool,
    /// Italic was asked for and the family has no italic face: slant the outlines.
    pub slant: bool,
}

/// The faces an engine draws with ([the crate](crate)), for every document of the process. Faces
/// are only added, so one handed out stays valid.
#[derive(Default)]
pub struct Fontbook {
    faces: RwLock<Vec<&'static Face>>,
    lendable: RwLock<Vec<Family>>,
}

/// The lightest weight that counts as bold.
const BOLD: u16 = 600;

/// A font file holds at most a few dozen faces; a damaged count is not followed further.
const MAX_FACES: u32 = 256;

/// How many faces the font file `data` holds: one, or as many as a collection lists; none when a
/// collection is too short for its own list, which the parser must not be given.
fn count_of(data: &[u8]) -> u32 {
    if !data.starts_with(b"ttcf") {
        return 1;
    }
    let count = data.get(8..12).and_then(|count| count.try_into().ok()).map_or(0, u32::from_be_bytes);
    let listed = usize::try_from(count).ok().and_then(|count| count.checked_mul(4)?.checked_add(12));
    if listed.is_some_and(|end| end <= data.len()) { count.min(MAX_FACES) } else { 0 }
}

/// The indices of the faces of `data`: those of `wanted` it has, every one when `wanted` is empty.
fn indices_of(data: &[u8], wanted: &[u32]) -> Vec<u32> {
    (0..count_of(data)).filter(|index| wanted.is_empty() || wanted.contains(index)).collect()
}

impl Fontbook {
    #[must_use]
    pub const fn new() -> Self {
        Self { faces: RwLock::new(Vec::new()), lendable: RwLock::new(Vec::new()) }
    }

    /// Adds the faces of font files the host lent, each file with the indices of its faces to add
    /// (every one when it lists none), all at once: a lookup sees the whole batch or none of it. A
    /// face lent before is skipped. Answers how many faces it added.
    pub fn lend(&self, files: Vec<(Vec<u8>, Vec<u32>)>) -> usize {
        let known = self.faces();
        let mut new: Vec<Face> = Vec::new();
        for (bytes, wanted) in files {
            // Read before the file is kept for good: a face the book has needs no second copy of it.
            let is_new = |index: &u32| {
                let Some(traits) = ttf_parser::Face::parse(&bytes, *index).ok().and_then(|font| Traits::of(&font)) else { return false };
                !known.iter().any(|face| face.is_lent() && *face.traits() == traits) && !new.iter().any(|face| *face.traits() == traits)
            };
            let indices: Vec<u32> = indices_of(&bytes, &wanted).into_iter().filter(is_new).collect();
            if indices.is_empty() {
                continue;
            }
            let data = known.iter().find(|face| face.data() == bytes.as_slice()).map(|face| face.data());
            let data = data.unwrap_or_else(|| Box::leak(bytes.into_boxed_slice()));
            new.extend(indices.into_iter().filter_map(|index| Face::parse(data, index, true)));
        }
        self.add(new)
    }

    /// Adds the faces of font files the kit ships, compiled in or read from its own package, all at
    /// once. The order they are added in is the order [`Fontbook::shipped_for`] tries them in. A face
    /// shipped before is skipped. Answers how many faces it added.
    pub fn ship(&self, files: &[&'static [u8]]) -> usize {
        let faces = |data: &'static [u8]| indices_of(data, &[]).into_iter().filter_map(move |index| Face::parse(data, index, false));
        self.add(files.iter().flat_map(|data| faces(data)).collect())
    }

    fn add(&self, new: Vec<Face>) -> usize {
        let mut faces = self.faces.write().unwrap_or_else(PoisonError::into_inner);
        let before = faces.len();
        for face in new {
            if !faces.iter().any(|known| known.is_lent() == face.is_lent() && known.traits() == face.traits()) {
                faces.push(Box::leak(Box::new(face)));
            }
        }
        faces.len() - before
    }

    /// Every face, in the order added.
    #[must_use]
    pub fn faces(&self) -> Vec<&'static Face> {
        self.faces.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// The face text of `family` is drawn with at `weight` (400 regular, 700 bold), upright or
    /// `italic`: a lent face of that name before a shipped one, then the nearest style (normal
    /// width, the slant, the weight). `None` when no face has the name: the kit draws the text in
    /// the face it stands in for the family with, and says so (`<kit>.font-substituted`).
    #[must_use]
    pub fn find(&self, family: &str, weight: u16, italic: bool) -> Option<Found> {
        let named: Vec<&'static Face> = self.faces().into_iter().filter(|face| face.is_named(family)).collect();
        let lent = named.iter().any(|face| face.is_lent());
        let face = named.into_iter().filter(|face| face.is_lent() == lent).min_by_key(|face| {
            let nearest = face.nearest_weight(weight);
            // Of two as near, the one further on the side asked for: bolder for bold, lighter otherwise.
            let wrong_side = if weight >= BOLD { nearest < weight } else { nearest > weight };
            (face.is_other_width(), face.is_italic() != italic, nearest.abs_diff(weight), wrong_side)
        })?;
        let nearest = face.nearest_weight(weight);
        Some(Found { face, weight: face.weights().map(|_| nearest), embolden: weight >= BOLD && nearest < BOLD, slant: italic && !face.is_italic() })
    }

    /// The first face the kit ships that draws `c`, for text whose own family does not.
    #[must_use]
    pub fn shipped_for(&self, c: char) -> Option<&'static Face> {
        self.faces().into_iter().find(|face| !face.is_lent() && face.covers(c))
    }

    /// Sets the families the host can lend (`KitDocument::set_font_families`).
    pub fn set_lendable(&self, families: Vec<Family>) {
        *self.lendable.write().unwrap_or_else(PoisonError::into_inner) = families;
    }

    /// The families the host can lend, which a font picker offers beside the kit's own.
    #[must_use]
    pub fn lendable(&self) -> Vec<Family> {
        self.lendable.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Whether the host can lend `family`, by either of the names it listed.
    #[must_use]
    pub fn can_lend(&self, family: &str) -> bool {
        let wanted = family.trim().to_lowercase();
        let lendable = self.lendable.read().unwrap_or_else(PoisonError::into_inner);
        lendable
            .iter()
            .any(|family| family.name.to_lowercase() == wanted || family.local_name.as_ref().is_some_and(|name| name.to_lowercase() == wanted))
    }
}
