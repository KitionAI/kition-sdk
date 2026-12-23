//! A score that is played while it is edited.

use std::collections::BTreeMap;
use std::sync::Arc;

use kition_media_mixer::{GRID, Mixer};
use kition_media_synth::Sound;

use crate::click::Metronome;
use crate::notes::Sorting;
use crate::part::{Player, players};
use crate::{Click, MakeInstrument, Plan, PlanError, ScoreError, Sounds};

/// How much of getting a plan ready is done in one call of [`Live::process`]: about this many notes are
/// touched, in under half a millisecond.
const WORK: usize = 32_768;

/// How many samples what sounded takes to fade when the music goes elsewhere.
const FADE: usize = 256;

/// The last sample there is: numbers beyond it are not exact in JavaScript.
const LAST: u64 = 1 << 53;

/// Below this what rings on is silent: −90 dB, less than a 16-bit sample tells.
const SILENCE: f32 = 3.162_277_7e-5;

/// A plan as it is played.
struct Stage {
    mixer: Mixer<Player>,
    /// What each strip is in the document.
    keys: Vec<u64>,
    clicks: Vec<Click>,
    sample_rate: u32,
}

/// A plan on its way to be played.
struct Coming {
    stage: Stage,
    /// The notes that are not in order yet, with the strips they are for.
    sorting: Vec<(usize, Sorting)>,
    /// For each strip, the one it was in the plan before.
    from: Vec<Option<usize>>,
    /// Nothing of the plan before goes on in it.
    fresh: bool,
}

/// Plays a [`Plan`] while it is edited: what is in it before an edit and after it keeps sounding.
///
/// ```
/// use kition_media_music::mixer::{Graph, Strip};
/// use kition_media_music::{Live, Part, PartNote, Plan, Score, synth};
///
/// let note = PartNote { key: 1, start: 0, end: 24_000, pitch: 60.0, velocity: 0.8 };
/// let part = Part { strip: 1, instrument: "bass".into(), notes: vec![note], ..Part::default() };
/// let mix = Graph { strips: vec![Strip::default(); 2], master: 0 };
/// let score = Score { sample_rate: 48_000, length: 48_000, parts: vec![part], mix };
/// let plan = Plan { score, keys: vec![0, 7], clicks: Vec::new() };
///
/// let mut live = Live::new();
/// live.replace(plan.clone(), &synth::create_instrument).unwrap();
/// live.play(true);
/// let (mut left, mut right) = ([0.0; 128], [0.0; 128]);
/// live.process(&mut left, &mut right);
/// assert_eq!(live.position(), 128);
/// // An edit, while it plays: strip 7 goes on.
/// live.replace(plan, &synth::create_instrument).unwrap();
/// // One that cannot be played is refused, and the one before plays on.
/// assert!(live.replace(Plan::default(), &synth::create_instrument).is_err());
/// ```
///
/// * [`Live::process`] does not allocate, lock or wait. Everything else may allocate.
/// * A plan played from its start sounds as [`Renderer`](crate::Renderer) gives it, to the bit.
/// * What a plan may take is limited, so that a damaged or malicious one is refused: at most
///   [`MAX_HELD`](crate::MAX_HELD) notes of a part held at once, and
///   [`mixer::MAX_MEMORY`](kition_media_mixer::MAX_MEMORY) for the effects of its mix. While an edit is on
///   its way there are up to three plans, each with its own.
/// * It stands at the start, stopped, until it is told otherwise. It does not stop at the end of the score.
pub struct Live {
    now: Option<Stage>,
    coming: Option<Coming>,
    /// The newest plan, while `coming` is still on its way.
    next: Option<Coming>,
    /// What is no more needed, until it can be given back outside of [`Live::process`].
    spent: Vec<(Option<Stage>, Vec<(usize, Sorting)>, Vec<Option<usize>>)>,
    sounds: Sounds,
    /// Sounds that were taken away and may still be fading.
    unheard: Vec<Arc<Sound>>,
    playing: bool,
    /// Where the music stands while it does not play.
    stand: u64,
    around: Option<(u64, u64)>,
    metronome: Metronome,
    /// The end of what sounded before the music went elsewhere, and how much of it is given.
    tail: [[f32; FADE]; 2],
    given: usize,
    /// Whether something has sounded since the music went where it stands.
    sounded: bool,
    /// For how many samples nothing has been heard while it stood.
    quiet: u64,
    peaks: Vec<[f32; 2]>,
}

impl Live {
    /// Without a plan it is silent, and the music waits.
    pub fn new() -> Live {
        Live {
            now: None,
            coming: None,
            next: None,
            spent: Vec::with_capacity(4),
            sounds: Sounds::new(),
            unheard: Vec::new(),
            playing: false,
            stand: 0,
            around: None,
            metronome: Metronome::default(),
            tail: [[0.0; FADE]; 2],
            given: FADE,
            sounded: false,
            quiet: 0,
            peaks: Vec::new(),
        }
    }

    /// Plays `plan` from now on in place of the one before, which goes on until this one is ready: at
    /// the next [`Live::process`], or some calls later when it has very many notes. An error leaves the
    /// one before as it is.
    ///
    /// A strip is the one with the same key before, and the master is always the master. Its instrument
    /// goes on if it is of the same kind, and so does each effect that is of the same kind in the same
    /// order. A note goes on if its key and pitch are the same and it is still held; others are let go
    /// of, and notes that are held now start. A take goes on if it is at the same sample of the same sound.
    /// What an edit makes louder, softer, new or gone glides there.
    pub fn replace(&mut self, mut plan: Plan, make: MakeInstrument) -> Result<(), PlanError> {
        plan.check()?;
        self.tidy();
        let before = self.coming.as_ref().map(|coming| &coming.stage).or(self.now.as_ref());
        let before = before.filter(|before| before.sample_rate == plan.score.sample_rate);
        let rate = plan.score.sample_rate as f32;
        let mut players = players(&plan.score, make, &self.sounds)?;
        let from = before.map_or_else(|| vec![None; plan.keys.len()], |before| matched(&plan, before));
        let mut sorting = Vec::with_capacity(plan.score.parts.len());
        for part in &mut plan.score.parts {
            sorting.push((part.strip, Sorting::new(std::mem::take(&mut part.notes))));
        }
        let old = |strip: usize| from.get(strip).copied().flatten().and_then(|from| before?.mixer.source(from));
        // Each strip has a player, so that what an edit takes from it can fade.
        for (strip, player) in players.iter_mut().enumerate() {
            let count = sorting.iter().find(|(of, _)| *of == strip).map_or(0, |(_, sorting)| sorting.len());
            player.get_or_insert_default().make_room(count, old(strip));
        }
        let mixer = Mixer::following(before.map(|before| (&before.mixer, &from[..])), &plan.score.mix, players, rate).map_err(ScoreError::from)?;
        let fresh = before.is_none();
        let stage = Stage { mixer, keys: plan.keys, clicks: plan.clicks, sample_rate: plan.score.sample_rate };
        self.peaks.resize(stage.keys.len(), [0.0; 2]);
        let coming = Coming { stage, sorting, from, fresh };
        if self.coming.is_none() {
            self.coming = Some(coming);
        } else {
            self.next = Some(coming);
        }
        Ok(())
    }

    /// The sound with this key, for this plan and all to come, at the sample rate of the plan; `None`
    /// forgets it. The takes that play it change to it where they are, without a click, and what a sampler
    /// plays is on it from the next note on. It is not copied, and its memory is given back in a later call
    /// of this, [`Live::replace`] or [`Live::sound_frames`], never in [`Live::process`].
    pub fn set_sound(&mut self, key: u64, sound: Option<Arc<Sound>>) {
        let before = match &sound {
            Some(sound) => self.sounds.insert(key, sound.clone()),
            None => self.sounds.remove(&key),
        };
        if before.as_ref().zip(sound.as_ref()).is_some_and(|(before, sound)| Arc::ptr_eq(before, sound)) {
            return;
        }
        let coming = [&mut self.coming, &mut self.next].into_iter().flatten().map(|coming| &mut coming.stage);
        for stage in self.now.iter_mut().chain(coming) {
            stage.mixer.sources_mut().for_each(|player| player.set_sound(key, sound.as_ref()));
        }
        if let Some(before) = before.filter(|before| !self.unheard.iter().any(|unheard| Arc::ptr_eq(unheard, before))) {
            self.unheard.push(before);
        }
        self.tidy();
    }

    /// How many samples of sound it keeps, those that were taken away and are still fading among them.
    pub fn sound_frames(&mut self) -> u64 {
        self.tidy();
        self.sounds.values().chain(&self.unheard).map(|sound| sound.frames()).sum()
    }

    /// Gives back the plans that are over, what an edit took out and is silent by now, and the sounds that
    /// nothing plays any more.
    fn tidy(&mut self) {
        self.spent.clear();
        if let Some(stage) = &mut self.now {
            stage.mixer.forget_silent();
            stage.mixer.sources_mut().for_each(Player::forget_silent);
        }
        self.unheard.retain(|sound| Arc::strong_count(sound) > 1);
    }

    /// Whether a plan is still on its way to be heard.
    pub fn is_replacing(&self) -> bool {
        self.coming.is_some()
    }

    /// Starts the music where it stands, the notes held there from their middle; or stops it there. While
    /// it stands its notes are let go of, instruments and effects ring on, and live notes are heard
    /// through the mix as it is at that sample. A stop, also when the music stands already, ends the one
    /// shots of samplers within 50 milliseconds, live ones too: they could be minutes long.
    pub fn play(&mut self, on: bool) {
        self.turn(on);
        if let Some(stage) = self.now.as_mut().filter(|_| !on) {
            stage.mixer.sources_mut().for_each(Player::end_one_shots);
        }
    }

    fn turn(&mut self, on: bool) {
        if on == self.playing {
            return;
        }
        self.stand = self.position();
        self.playing = on;
        let Some(stage) = &mut self.now else { return };
        let silent = u64::from(stage.sample_rate) / 2 + stage.mixer.echo();
        if on && (!self.sounded || self.quiet >= silent) {
            // Nothing is lost by starting afresh, and then a mix that comes out late starts at once.
            self.go(self.stand);
        } else {
            stage.turn(self.stand, on);
        }
    }

    /// Goes to `sample`. What sounded before, live notes too, fades within some milliseconds; the next
    /// sample given is that one, however late the mix comes out.
    pub fn seek(&mut self, sample: u64) {
        self.fade();
        self.go(sample.min(LAST));
    }

    /// Plays from `from` up to `to` again and again, once the music gets to `to` from before it. Notes held
    /// at the end are let go of, effects ring on. `None`, or a loop without a sample in it, plays on.
    pub fn set_loop(&mut self, around: Option<(u64, u64)>) {
        self.around = around.map(|(from, to)| (from, to.min(LAST))).filter(|(from, to)| from < to);
        let heard = self.position();
        let Some((from, to)) = self.around.filter(|(_, to)| self.playing && heard < *to) else { return };
        // Where the mix comes out late, the end may be computed already and not heard yet.
        if let Some(stage) = &mut self.now
            && let Some(over) = stage.mixer.position().checked_sub(to)
        {
            stage.turn(from + over % (to - from), true);
        }
    }

    /// The sample of the music that is heard next.
    pub fn position(&self) -> u64 {
        match &self.now {
            Some(stage) if self.playing => stage.mixer.heard(stage.mixer.clock()).sample,
            _ => self.stand,
        }
    }

    /// Plays a live note on a strip's instrument, until [`Live::note_off`] with the same `key`. Strips
    /// are those of the newest plan. A pitch or a velocity that is out of range is brought into it, and
    /// one that is no number or no sound is not played.
    pub fn note_on(&mut self, strip: usize, key: u32, pitch: f32, velocity: f32) {
        if !pitch.is_finite() || velocity.is_nan() || velocity <= 0.0 {
            return;
        }
        if let Some(player) = self.player(strip) {
            player.key_down(key, pitch.clamp(0.0, 127.0), velocity.min(1.0));
            self.sounded = true;
            self.quiet = 0;
        }
    }

    /// Lets go of a live note.
    pub fn note_off(&mut self, strip: usize, key: u32) {
        if let Some(player) = self.player(strip) {
            player.key_up(key);
        }
    }

    /// How loud the metronome is that tells the plan's clicks as the music plays; 0 is off. It is heard
    /// beside the mix and is on no strip.
    pub fn set_metronome(&mut self, gain: f32) {
        self.metronome.gain = if gain.is_finite() { gain.clamp(0.0, 4.0) } else { 0.0 };
    }

    /// How many strips the newest plan has.
    pub fn strips(&self) -> usize {
        self.peaks.len()
    }

    /// The highest level of each strip of the newest plan after its volume since the last call, left and
    /// right.
    pub fn take_peaks(&mut self) -> &[[f32; 2]] {
        for strip in 0..self.peaks.len() {
            let at = self.place(strip);
            let peak = self.now.as_mut().zip(at).map_or([0.0; 2], |(stage, at)| stage.mixer.take_peak(at));
            if let Some(slot) = self.peaks.get_mut(strip) {
                *slot = peak;
            }
        }
        &self.peaks
    }

    /// The next `left.len()` samples. `right` is as long as `left`.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.prepare();
        self.give(left, right);
        if self.playing {
            (self.sounded, self.quiet) = (true, 0);
        } else if left.iter().chain(&*right).all(|sample| sample.abs() < SILENCE) {
            self.quiet += left.len() as u64;
        } else {
            self.quiet = 0;
        }
    }

    /// Where a strip of the newest plan is in the one that is heard.
    fn place(&self, strip: usize) -> Option<usize> {
        let mut at = strip;
        for coming in [&self.next, &self.coming].into_iter().flatten() {
            at = (*coming.from.get(at)?)?;
        }
        self.now.as_ref().is_some_and(|stage| at < stage.keys.len()).then_some(at)
    }

    fn player(&mut self, strip: usize) -> Option<&mut Player> {
        let at = self.place(strip)?;
        self.now.as_mut()?.mixer.source_mut(at)
    }

    /// Gets the plan that is coming a little further, and plays it when it is ready.
    fn prepare(&mut self) {
        let Some(coming) = &mut self.coming else { return };
        let mut work = WORK;
        for (strip, sorting) in coming.sorting.iter_mut().filter(|(_, sorting)| !sorting.is_taken()) {
            if !sorting.step(&mut work) {
                return;
            }
            if let Some(player) = coming.stage.mixer.source_mut(*strip) {
                player.set_notes(sorting.take());
            }
        }
        // What the edit before took out has to be silent first.
        if self.now.as_ref().is_some_and(|stage| !stage.mixer.is_settled()) && !coming.fresh {
            return;
        }
        let Some(Coming { mut stage, sorting, from, fresh }) = self.coming.take() else { return };
        self.coming = self.next.take();
        if fresh {
            self.stand = self.position();
            self.fade();
            self.spent.push((self.now.replace(stage), sorting, from));
            self.go(self.stand);
        } else if let Some(mut old) = self.now.take() {
            stage.mixer.take_over(&mut old.mixer, Player::take_over);
            let sample = stage.mixer.position();
            for (strip, _) in from.iter().enumerate().filter(|(_, from)| from.is_none()) {
                if let Some(player) = stage.mixer.source_mut(strip) {
                    player.come_in(sample, self.playing);
                }
            }
            self.now = Some(stage);
            self.spent.push((Some(old), sorting, from));
        }
    }

    /// Keeps the next moment of what sounds, to be heard fading under what comes after it.
    fn fade(&mut self) {
        if !self.sounded {
            return;
        }
        let mut tail = [[0.0; FADE]; 2];
        let [left, right] = &mut tail;
        // With the end of what is fading already.
        self.give(left, right);
        for side in &mut tail {
            for (i, sample) in side.iter_mut().enumerate() {
                *sample *= (FADE - i) as f32 / (FADE + 1) as f32;
            }
        }
        (self.tail, self.given) = (tail, 0);
    }

    /// Goes to `sample` with nothing of what sounded before.
    fn go(&mut self, sample: u64) {
        self.stand = sample;
        (self.sounded, self.quiet) = (false, 0);
        self.metronome.silence();
        let Some(stage) = &mut self.now else { return };
        stage.mixer.sources_mut().for_each(|player| player.moving = self.playing);
        stage.mixer.seek(sample);
        if !self.playing {
            stage.mixer.turn(sample, false);
            return;
        }
        // What an effect answers late is computed here.
        let mut late = stage.mixer.latency();
        let mut unheard = [[0.0; GRID]; 2];
        while late > 0 {
            let count = late.min(GRID as u64);
            let [left, right] = &mut unheard;
            stage.advance(&mut left[..count as usize], &mut right[..count as usize], self.around);
            late -= count;
        }
        stage.mixer.clear_peaks();
    }

    /// The next samples of all that sounds.
    fn give(&mut self, left: &mut [f32], right: &mut [f32]) {
        let Some(stage) = &mut self.now else {
            left.fill(0.0);
            right.fill(0.0);
            return;
        };
        let clock = stage.mixer.clock();
        stage.advance(left, right, self.around.filter(|_| self.playing));
        let clicks = if self.playing { &stage.clicks[..] } else { &[] };
        self.metronome.sound(clicks, &stage.mixer, clock, stage.sample_rate as f32, left, right);
        let [tail_left, tail_right] = &self.tail;
        for ((left, right), (tail_left, tail_right)) in left.iter_mut().zip(right.iter_mut()).zip(tail_left.iter().zip(tail_right).skip(self.given)) {
            *left += tail_left;
            *right += tail_right;
        }
        self.given = (self.given + left.len()).min(FADE);
    }
}

impl Default for Live {
    fn default() -> Live {
        Live::new()
    }
}

impl Stage {
    /// The next samples of the mix, back to the start of a loop at its end.
    fn advance(&mut self, left: &mut [f32], right: &mut [f32], around: Option<(u64, u64)>) {
        let frames = left.len().min(right.len());
        let mut done = 0;
        while done < frames {
            let ahead = around.and_then(|(_, to)| to.checked_sub(self.mixer.position())).filter(|ahead| *ahead > 0).unwrap_or(u64::MAX);
            let count = ahead.min((frames - done) as u64);
            let until = done + count as usize;
            self.mixer.process(&mut left[done..until], &mut right[done..until]);
            done = until;
            if let Some((from, _)) = around.filter(|_| count == ahead) {
                self.turn(from, true);
            }
        }
    }

    fn turn(&mut self, sample: u64, moving: bool) {
        self.mixer.turn(sample, moving);
        self.mixer.sources_mut().for_each(|player| player.turn(sample, moving));
    }
}

/// For each strip of `plan`, the one it was in `before`.
fn matched(plan: &Plan, before: &Stage) -> Vec<Option<usize>> {
    let master = before.mixer.master();
    let mut places = BTreeMap::new();
    for (at, key) in before.keys.iter().enumerate().filter(|(at, _)| *at != master) {
        places.entry(*key).or_insert(at);
    }
    let strips = plan.keys.iter().enumerate();
    strips.map(|(at, key)| if at == plan.score.mix.master { Some(master) } else { places.remove(key) }).collect()
}
