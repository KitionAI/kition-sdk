//! A mix made of its graph, afresh or going on from the one before an edit.

use crate::channel::{Channel, Fitted, QUIET, Tapped, Way};
use crate::course::Course;
use crate::lane::GLIDE;
use crate::{Graph, GraphError, Insert, MAX_MEMORY, Mixer, Source, Strip};

/// Above this many pairs of effects, those of two strips are matched by place alone.
const PAIRS: usize = 4_096;

impl<S: Source> Mixer<S> {
    /// A mixer for `graph` that is to go on from `old` with [`Mixer::take_over`]; `from` gives for each
    /// strip the one of `old`'s graph it was, each at most once. An effect stays with a strip if it is of
    /// the same kind in the same order. `sample_rate` is the same as `old`'s.
    ///
    /// Strips that are not heard because others are soloed are computed all the same, so that they are
    /// heard at once when they are wanted.
    pub fn following(
        old: Option<(&Mixer<S>, &[Option<usize>])>,
        graph: &Graph,
        sources: Vec<Option<S>>,
        sample_rate: f32,
    ) -> Result<Mixer<S>, GraphError> {
        let mut mixer = Mixer::build(graph, sources, sample_rate, old)?;
        if old.is_none() {
            mixer.seek(0);
        }
        Ok(mixer)
    }

    pub(crate) fn build(
        graph: &Graph,
        sources: Vec<Option<S>>,
        sample_rate: f32,
        old: Option<(&Mixer<S>, &[Option<usize>])>,
    ) -> Result<Mixer<S>, GraphError> {
        let lasting = graph.order()?;
        // Before any of it is taken.
        let memory = graph.memory(sample_rate);
        if memory > MAX_MEMORY {
            return Err(GraphError::TooMuchMemory(memory));
        }
        let count = graph.strips.len();
        let mut mixer = Mixer {
            channels: Vec::with_capacity(count),
            order: Vec::new(),
            lasting,
            master: graph.master,
            inputs: Vec::new(),
            clock: 0,
            course: Course::new(),
            lates: Vec::new(),
            rests: false,
            settled: 0,
            places: Vec::new(),
        };
        let was = |at: usize| old.and_then(|(old, from)| Some((*from.get(at)?)?).filter(|was| *was < old.strips()).map(|was| (was, old)));
        let mut sources = sources.into_iter();
        for (at, strip) in graph.strips.iter().enumerate() {
            let before = was(at).and_then(|(was, old)| old.channels.get(was));
            let inserts = fit(strip, before.map(|before| &before.inserts[..]), sample_rate)?;
            let mut channel = Channel::new(strip, sources.next().flatten(), inserts);
            channel.from = was(at).map(|(was, _)| was);
            mixer.channels.push(channel);
        }
        mixer.connect(graph, memory)?;
        if let Some((old, _)) = old {
            mixer.let_leave(old, graph);
            let now = |late: u64| old.course.stretch(old.clock, late).sample;
            for insert in mixer.channels.iter_mut().flat_map(|channel| &mut channel.inserts).filter(|insert| insert.from.is_none()) {
                insert.reset(now(insert.late));
            }
        }
        mixer.order.clone_from(&mixer.lasting);
        mixer.inputs = vec![QUIET; mixer.channels.len()];
        if let Some((old, _)) = old {
            mixer.order_with_leaving(old);
        }
        Ok(mixer)
    }

    /// How many strips its graph has.
    pub(crate) fn strips(&self) -> usize {
        self.lasting.len()
    }

    /// Lines up what arrives at each strip, and makes the ways between them. The effects take `memory`
    /// bytes, and with them the lines may not be too much.
    fn connect(&mut self, graph: &Graph, memory: u64) -> Result<(), GraphError> {
        // How late the sound arrives at each strip: as late as the latest way in.
        let mut arrives = vec![0u64; self.channels.len()];
        for &at in &self.lasting {
            let mut late = arrives[at];
            for insert in &mut self.channels[at].inserts {
                insert.late = late;
                self.lates.extend([late, late + insert.latency]);
                if insert.stays {
                    late += insert.latency;
                }
            }
            self.channels[at].late = late;
            self.lates.push(late);
            for to in graph.feeds(at) {
                arrives[to] = arrives[to].max(late);
            }
        }
        self.lates.sort_unstable();
        self.lates.dedup();
        let waits =
            (0..graph.strips.len()).flat_map(|at| graph.feeds(at).map(move |to| (at, to))).map(|(at, to)| arrives[to] - self.channels[at].late);
        let memory = waits.map(Way::memory).fold(memory, u64::saturating_add);
        if memory > MAX_MEMORY {
            return Err(GraphError::TooMuchMemory(memory));
        }
        for ((at, strip), open) in graph.strips.iter().enumerate().zip(graph.open()) {
            let late = self.channels[at].late;
            for (send, open) in strip.sends.iter().zip(open.sends) {
                let tapped = if send.pre_fader { Tapped::BeforeFader } else { Tapped::AfterFader };
                self.channels[at].ways.push(Way::new(send.to, tapped, Some(send.level_db.clone()), open, arrives[send.to] - late));
            }
            if at != graph.master {
                let to = strip.output.unwrap_or(graph.master);
                self.channels[at].ways.push(Way::new(to, Tapped::AfterPan, None, open.output, arrives[to] - late));
            }
        }
        Ok(())
    }

    /// Finds each way of `old` here, and makes room for the strips and ways that are no more.
    fn let_leave(&mut self, old: &Mixer<S>, graph: &Graph) {
        self.places = vec![None; old.channels.len()];
        for (at, channel) in self.channels.iter().enumerate() {
            if let Some(place) = channel.from.and_then(|from| self.places.get_mut(from)) {
                *place = Some(at);
            }
        }
        for from in 0..old.strips() {
            if self.places[from].is_none() {
                self.places[from] = Some(self.channels.len());
                let mut leaving = Channel::new(&Strip::default(), None, Vec::new());
                leaving.from = Some(from);
                self.channels.push(leaving);
            }
        }
        for channel in self.channels.iter_mut().take(graph.strips.len()) {
            let Some(before) = channel.from.and_then(|from| old.channels.get(from)) else { continue };
            for (from, way) in before.ways.iter().enumerate() {
                let Some(to) = self.places.get(way.to).copied().flatten() else { continue };
                let same = channel.ways.iter_mut().find(|new| new.from.is_none() && new.to == to && new.tapped == way.tapped);
                match same {
                    Some(new) => new.from = Some(from),
                    None if way.is_empty() => {}
                    None => channel.ways.push(Way::leaving(to, from, way)),
                }
            }
        }
    }

    /// An order in which what is on its way out is computed too. Where there is none, because strips
    /// that fed one another now do it the other way round, it is not computed any more.
    fn order_with_leaving(&mut self, old: &Mixer<S>) {
        let count = self.channels.len();
        let strips = self.strips();
        if count == strips && self.channels.iter().all(|channel| channel.ways.iter().all(|way| way.stays)) {
            return;
        }
        let mut feeds: Vec<Vec<usize>> = self.channels.iter().map(|channel| channel.ways.iter().map(|way| way.to).collect()).collect();
        for (channel, feeds) in self.channels.iter().zip(&mut feeds).skip(strips) {
            let Some(before) = channel.from.and_then(|from| old.channels.get(from)) else { continue };
            feeds.extend(before.ways.iter().filter_map(|way| self.places.get(way.to).copied().flatten()));
        }
        let mut waiting = vec![0usize; count];
        feeds.iter().flatten().for_each(|to| waiting[*to] += 1);
        let mut order: Vec<usize> = (0..count).filter(|at| waiting[*at] == 0).collect();
        let mut next = 0;
        while let Some(&at) = order.get(next) {
            next += 1;
            for &to in &feeds[at] {
                waiting[to] -= 1;
                if waiting[to] == 0 {
                    order.push(to);
                }
            }
        }
        if order.len() == count {
            self.order = order;
        } else {
            for channel in &mut self.channels {
                channel.ways.retain(|way| way.stays);
            }
        }
    }

    /// Whether all that the last edit took out is silent. Until then [`Mixer::following`] would cut it off.
    pub fn is_settled(&self) -> bool {
        self.settled <= self.clock
    }

    /// Goes on from `old`, the mix it was made with [`Mixer::following`] for, at the sample `old` is at.
    /// `join` does it for the sources of a strip that is in both, the new one first, and answers whether
    /// something of the old one is still to fade. It does not allocate; what is left of `old` is of no
    /// more use.
    pub fn take_over(&mut self, old: &mut Mixer<S>, mut join: impl FnMut(&mut S, &mut S) -> bool) {
        self.clock = old.clock;
        std::mem::swap(&mut self.course, &mut old.course);
        let (course, clock, strips) = (&self.course, self.clock, self.lasting.len());
        let music = |late: u64| course.stretch(clock, late).sample;
        let mut fading = 0;
        for (at, channel) in self.channels.iter_mut().enumerate() {
            let Some(before) = channel.from.and_then(|from| old.channels.get_mut(from)) else { continue };
            if at < strips {
                fading = fading.max(channel.take_over(before, music));
                if let (Some(new), Some(old)) = (&mut channel.source, &mut before.source)
                    && join(new, old)
                {
                    fading = fading.max(GLIDE);
                }
            } else {
                std::mem::swap(channel, before);
                let left = channel.leave(&self.places, music);
                channel.until = Some(clock + u64::from(left));
                fading = fading.max(left);
            }
        }
        self.settled = clock + u64::from(fading);
    }
}

/// The effects of a strip; with those it had `before`, the ones it keeps and the ones on their way out
/// among them.
fn fit(strip: &Strip, before: Option<&[Fitted]>, sample_rate: f32) -> Result<Vec<Fitted>, GraphError> {
    let now: Vec<&Insert> = strip.inserts.iter().filter(|insert| insert.enabled).collect();
    let before: Vec<(usize, &Fitted)> = before.unwrap_or_default().iter().enumerate().filter(|(_, fitted)| fitted.stays).collect();
    let had: Vec<&str> = before.iter().map(|(_, fitted)| &fitted.kind[..]).collect();
    let has: Vec<&str> = now.iter().map(|insert| &insert.effect[..]).collect();
    let mut kept = same(&had, &has).into_iter().peekable();
    let mut inserts = Vec::with_capacity(now.len());
    let mut left = before.iter().enumerate().peekable();
    for (at, insert) in now.iter().enumerate() {
        let from = kept.next_if(|(_, new)| *new == at).map(|(old, _)| old);
        let Some(from) = from else {
            inserts.push(Fitted::new(insert, sample_rate)?);
            continue;
        };
        while let Some((_, (place, old))) = left.next_if(|(place, _)| *place < from) {
            inserts.push(Fitted::going_on(None, *place, old));
        }
        if let Some((_, (place, old))) = left.next() {
            inserts.push(Fitted::going_on(Some(insert), *place, old));
        }
    }
    inserts.extend(left.map(|(_, (place, old))| Fitted::going_on(None, *place, old)));
    Ok(inserts)
}

/// The longest row of effects that is in both, in the same order: pairs of their places.
fn same(old: &[&str], new: &[&str]) -> Vec<(usize, usize)> {
    if old.len() * new.len() > PAIRS {
        return (0..old.len().min(new.len())).filter(|at| old[*at] == new[*at]).map(|at| (at, at)).collect();
    }
    // The length of the longest row from each pair of places on.
    let mut longest = vec![vec![0usize; new.len() + 1]; old.len() + 1];
    for a in (0..old.len()).rev() {
        for b in (0..new.len()).rev() {
            longest[a][b] = if old[a] == new[b] { longest[a + 1][b + 1] + 1 } else { longest[a + 1][b].max(longest[a][b + 1]) };
        }
    }
    let (mut a, mut b) = (0, 0);
    let mut pairs = Vec::new();
    while a < old.len() && b < new.len() {
        if old[a] == new[b] {
            pairs.push((a, b));
            (a, b) = (a + 1, b + 1);
        } else if longest[a + 1][b] >= longest[a][b + 1] {
            a += 1;
        } else {
            b += 1;
        }
    }
    pairs
}
