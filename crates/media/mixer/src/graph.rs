//! What a mix is made of, and the order it is computed in.

use crate::Lane;

/// The most strips a graph has.
pub const MAX_STRIPS: usize = 1024;

/// The most memory the effects of a mix take, with the lines that hold sound back for a late one, in
/// bytes: 512 MiB, at 48,000 samples a second more than 80 of the effect that takes most and more than 300
/// delays.
pub const MAX_MEMORY: u64 = 512 << 20;

/// An effect on a strip.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Insert {
    /// An id of [`kition_media_audio_dsp::effects()`].
    pub effect: String,
    /// The parameters that differ from their defaults, by id.
    pub params: Vec<(String, Lane)>,
    pub enabled: bool,
    /// How much of the effect is heard: 0 the sound before it, 1 only the effect.
    pub mix: Lane,
}

/// A copy of a strip's sound to another strip.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Send {
    /// The strip it goes to, by place.
    pub to: usize,
    pub level_db: Lane,
    /// Taken before the strip's mute and volume.
    pub pre_fader: bool,
}

/// One channel of the mixer. The sound passes its inserts, then mute and volume, then pan.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Strip {
    pub inserts: Vec<Insert>,
    pub volume_db: Lane,
    /// Balance, −1 left to 1 right.
    pub pan: Lane,
    /// Silent from 0.5 up.
    pub muted: Lane,
    pub solo: bool,
    pub sends: Vec<Send>,
    /// The strip it plays into, by place; `None` is the master.
    pub output: Option<usize>,
}

/// The strips and which of them is the master, the one that is heard.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Graph {
    pub strips: Vec<Strip>,
    pub master: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GraphError {
    /// There are more than [`MAX_STRIPS`] strips.
    TooManyStrips(usize),
    /// The master, an output or a send names a strip there is not.
    NoStrip(usize),
    /// The master plays into, or sends to, another strip.
    MasterFeeds,
    /// These strips feed one another in a ring, each the next and the last the first.
    Loop(Vec<usize>),
    /// There is no effect with this id.
    UnknownEffect(String),
    /// The effects would take so many bytes, more than [`MAX_MEMORY`].
    TooMuchMemory(u64),
}

impl std::fmt::Display for GraphError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GraphError::TooManyStrips(n) => write!(f, "a mix has at most {MAX_STRIPS} strips, not {n}"),
            GraphError::NoStrip(at) => write!(f, "there is no strip {at}"),
            GraphError::MasterFeeds => write!(f, "the master plays into no other strip"),
            GraphError::Loop(ring) => write!(f, "strips {ring:?} feed one another in a ring"),
            GraphError::UnknownEffect(id) => write!(f, "there is no effect `{id}`"),
            GraphError::TooMuchMemory(bytes) => write!(f, "the effects of a mix take at most {} MiB, not {}", MAX_MEMORY >> 20, bytes >> 20),
        }
    }
}

impl std::error::Error for GraphError {}

/// At least the bytes an effect takes for two channels at a sample rate.
fn memory(effect: &str, sample_rate: f32) -> u64 {
    // For each sample a second, and beside that.
    let (each, more) = match effect {
        "multitapDelay" => (129.0, 0),
        "convolutionReverb" => (122.0, 0),
        "analogDelay" => (97.0, 0),
        "delay" => (33.0, 0),
        "reverb" | "surroundReverb" | "mastering" => (6.0, 10_000),
        "denoise" | "dereverb" | "pitchShifter" | "fftFilter" => (4.0, 190_000),
        "loudnessMeter" => (0.0, 300_000),
        "clickRemover" => (0.0, 50_000),
        "chorusFlanger" | "flanger" | "limiter" => (1.0, 8_000),
        "vibrato" => (0.17, 2_000),
        _ => (0.0, 8_000),
    };
    ((f64::from(sample_rate.max(0.0)).floor() * each) as u64).saturating_add(more)
}

impl Graph {
    /// At least the bytes its effects take, those that are off left out.
    pub fn memory(&self, sample_rate: f32) -> u64 {
        let inserts = self.strips.iter().flat_map(|strip| &strip.inserts).filter(|insert| insert.enabled);
        inserts.map(|insert| memory(&insert.effect, sample_rate)).fold(0, u64::saturating_add)
    }

    /// Where strip `at` plays to: its output, then its sends.
    pub(crate) fn feeds(&self, at: usize) -> impl Iterator<Item = usize> + '_ {
        let strip = &self.strips[at];
        let output = (at != self.master).then_some(strip.output.unwrap_or(self.master));
        output.into_iter().chain(strip.sends.iter().map(|send| send.to))
    }

    /// The strips in an order where each comes after every strip that feeds it.
    pub fn order(&self) -> Result<Vec<usize>, GraphError> {
        let count = self.strips.len();
        if count > MAX_STRIPS {
            return Err(GraphError::TooManyStrips(count));
        }
        if self.master >= count {
            return Err(GraphError::NoStrip(self.master));
        }
        if self.strips[self.master].output.is_some() || !self.strips[self.master].sends.is_empty() {
            return Err(GraphError::MasterFeeds);
        }
        let mut waiting = vec![0usize; count];
        for to in (0..count).flat_map(|at| self.feeds(at)) {
            *waiting.get_mut(to).ok_or(GraphError::NoStrip(to))? += 1;
        }
        let mut order: Vec<usize> = (0..count).filter(|at| waiting[*at] == 0).collect();
        let mut next = 0;
        while let Some(&at) = order.get(next) {
            next += 1;
            for to in self.feeds(at) {
                waiting[to] -= 1;
                if waiting[to] == 0 {
                    order.push(to);
                }
            }
        }
        if order.len() == count { Ok(order) } else { Err(GraphError::Loop(self.ring(&waiting))) }
    }

    /// One ring among the strips still `waiting` for one that feeds them.
    fn ring(&self, waiting: &[usize]) -> Vec<usize> {
        // Each of them is fed by another of them: walk back until one comes up again.
        let feeder = |of: usize| (0..waiting.len()).find(|at| waiting[*at] > 0 && self.feeds(*at).any(|to| to == of));
        let mut walked: Vec<usize> = waiting.iter().position(|left| *left > 0).into_iter().collect();
        while let Some(from) = walked.last().copied().and_then(feeder) {
            if let Some(start) = walked.iter().position(|at| *at == from) {
                walked.drain(..start);
                walked.reverse();
                break;
            }
            walked.push(from);
        }
        walked
    }

    /// Which strips play into their output when some are soloed: those, what feeds them and what they
    /// feed. A strip that only sends to one of them is not among them, though what it sends is heard.
    /// Whether a strip is muted is not looked at. Every output and send must name a strip there is.
    pub fn heard(&self) -> Vec<bool> {
        self.open().into_iter().map(|ways| ways.output).collect()
    }

    /// Which ways out of each strip are heard when some are soloed: all of a soloed strip's and of what
    /// it feeds, and of the others those that lead to a soloed one. So a soloed submix has everything
    /// sent to it, and what is sent there is not heard beside it.
    pub(crate) fn open(&self) -> Vec<Open> {
        let count = self.strips.len();
        let soloed: Vec<usize> = (0..count).filter(|at| *at != self.master && self.strips[*at].solo).collect();
        let spread = |next: &dyn Fn(usize) -> Vec<usize>| {
            let mut reached = vec![soloed.is_empty(); count];
            let mut waiting = soloed.clone();
            while let Some(at) = waiting.pop() {
                if !std::mem::replace(&mut reached[at], true) {
                    waiting.extend(next(at));
                }
            }
            reached
        };
        let fed = spread(&|at| self.feeds(at).collect());
        let feeding = spread(&|at| (0..count).filter(|from| self.feeds(*from).any(|to| to == at)).collect());
        let strips = self.strips.iter().enumerate();
        strips
            .map(|(at, strip)| Open {
                output: at == self.master || fed[at] || feeding[strip.output.unwrap_or(self.master)],
                sends: strip.sends.iter().map(|send| fed[at] || feeding[send.to]).collect(),
            })
            .collect()
    }
}

/// Which ways out of a strip are heard.
pub(crate) struct Open {
    pub(crate) output: bool,
    /// One for each of its sends.
    pub(crate) sends: Vec<bool>,
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn graph(outputs: &[Option<usize>], sends: &[(usize, usize)]) -> Graph {
        let mut strips: Vec<Strip> = outputs.iter().map(|output| Strip { output: *output, ..Strip::default() }).collect();
        for (from, to) in sends {
            strips[*from].sends.push(Send { to: *to, ..Send::default() });
        }
        Graph { strips, master: 0 }
    }

    #[test]
    fn a_strip_comes_after_what_feeds_it() {
        // 1 → 3, 2 → master, 2 sends to 3, 3 → 4 → master.
        let order = graph(&[None, Some(3), None, Some(4), None], &[(2, 3)]).order().unwrap();
        let place = |strip: usize| order.iter().position(|at| *at == strip).unwrap();
        assert_eq!(order.len(), 5);
        assert!(place(1) < place(3) && place(2) < place(3) && place(3) < place(4) && place(4) < place(0));
    }

    #[test]
    fn a_ring_is_refused_and_named() {
        let Err(GraphError::Loop(mut ring)) = graph(&[None, None, Some(3), Some(4), None], &[(4, 2)]).order() else { panic!("a ring") };
        assert_eq!(ring.len(), 3);
        // In the order they feed one another: 2 → 3 → 4 → 2.
        let first = ring.iter().position(|at| *at == 2).unwrap();
        ring.rotate_left(first);
        assert_eq!(ring, [2, 3, 4]);
        assert_eq!(graph(&[None, Some(1)], &[]).order(), Err(GraphError::Loop(vec![1])), "a strip into itself");
    }

    #[test]
    fn a_strip_that_is_not_there_is_refused() {
        assert_eq!(graph(&[None, Some(7)], &[]).order(), Err(GraphError::NoStrip(7)));
        assert_eq!(graph(&[None, None], &[(0, 1)]).order(), Err(GraphError::MasterFeeds));
        assert_eq!(Graph::default().order(), Err(GraphError::NoStrip(0)));
    }

    #[test]
    fn solo_keeps_the_way_to_the_master() {
        let mut graph = graph(&[None, Some(3), Some(3), None, None], &[(1, 4)]);
        assert_eq!(graph.heard(), [true; 5]);
        graph.strips[1].solo = true;
        assert_eq!(graph.heard(), [true, true, false, true, true], "its submix and the strip it sends to");
        graph.strips[1].solo = false;
        graph.strips[3].solo = true;
        assert_eq!(graph.heard(), [true, true, true, true, false], "a submix with what feeds it");
        graph.strips[3].solo = false;
        graph.strips[4].solo = true;
        assert_eq!(graph.heard(), [true, false, false, false, true], "what only sends to it is heard through it alone");
        assert_eq!(graph.open()[1].sends, [true]);
    }
}
