//! A neutral edit timeline: the model the interchange formats (`kition-media-interchange`) read
//! and write, and that an editing kit maps its own document to and from.
//!
//! A [`Timeline`] is a fragment of an editing project: a tree of [`Bin`]s, the [`Item`]s they hold
//! (media, sequences, and items no interchange format carries), and in each [`Sequence`] video and
//! audio [`Track`]s of [`Clip`]s, [`Transition`]s and [`Marker`]s.
//!
//! - **Ids are the caller's.** Every item, bin, track, clip, transition and marker has a `u64` id.
//!   When a kit exports, it gives its own ids, and the formats keep them (OTIO writes them, AAF
//!   derives its identifiers from them, the audio an AAF or OMF export needs is asked for by
//!   them). When a format is read, the reader counts ids from 1 in document order
//!   ([`Timeline::alloc_id`]) and the kit maps them to its own.
//! - **Effects are descriptions, not a closed list** ([`Effect`]): the kit describes each of its
//!   effects (id, name, category, parameters with labels, defaults and keyframes); a reader asks
//!   the kit's [`Catalog`] what an effect it finds is.
//! - **What the formats define is typed**: a clip's transform, opacity, blend mode, volume, pan
//!   and speed ([`Clip`]), a transition's standard kind ([`StandardTransition`]).
//! - **What only the kit knows rides along**: each sequence, track, clip, transition and effect
//!   has an `ext` value the formats do not interpret; OpenTimelineIO writes it into the producer's
//!   metadata and reads it back ([`Producer`]).

#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable))]

pub mod keyframe;

use std::collections::BTreeMap;

pub use keyframe::{DEFAULT_INFLUENCE, Interpolation, Keyframe, Param, Point, Property, Value, cubic_bezier_y_for_x};
use kition_media_source::{Generator, MediaInfo};
use kition_media_time::{FrameRate, Tick};
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------------------------
// Producer and catalogue
// ---------------------------------------------------------------------------------------------

/// The product that writes or reads a document, which the formats name where they name one: AAF
/// and OMF identification and tagged values, the OpenTimelineIO metadata key, the Final Cut Pro 7
/// XML generator ids, the FCPXML uids. A reader recognises only the producer it is given; what this
/// crate types is read whoever wrote it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Producer {
    /// The product's name, for example `Kition Film`.
    pub name: String,
    /// The product's key in documents, for example `kition-film`.
    pub namespace: String,
    /// The product's version, for example `0.2.11`.
    pub version: String,
}

/// What a kit's effects are, asked by a reader for an effect or transition it finds in a document.
/// Each answer is the effect's description with every parameter at its default.
pub trait Catalog {
    /// The effect with this id (`None`: the kit has none, or it is a fixed property of every clip).
    fn effect(&self, id: &str) -> Option<Effect>;
    /// The effect with this display name (compared without case), as [`Catalog::effect`].
    fn effect_named(&self, name: &str) -> Option<Effect>;
    /// The kit's effect for a standard transition (its nearest, when it has not that one).
    fn transition(&self, standard: StandardTransition) -> Effect;
}

// ---------------------------------------------------------------------------------------------
// Labels, markers, channels
// ---------------------------------------------------------------------------------------------

/// Label colours.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Label {
    Violet,
    Iris,
    Caribbean,
    Lavender,
    Cerulean,
    Forest,
    Rose,
    Mango,
    Purple,
    Blue,
    Teal,
    Magenta,
    Tan,
    Green,
    Brown,
    Yellow,
}

impl Label {
    pub const ALL: [Label; 16] = [
        Label::Violet,
        Label::Iris,
        Label::Caribbean,
        Label::Lavender,
        Label::Cerulean,
        Label::Forest,
        Label::Rose,
        Label::Mango,
        Label::Purple,
        Label::Blue,
        Label::Teal,
        Label::Magenta,
        Label::Tan,
        Label::Green,
        Label::Brown,
        Label::Yellow,
    ];

    /// The display name, which interchange files show.
    pub fn name(self) -> &'static str {
        match self {
            Label::Violet => "Violet",
            Label::Iris => "Iris",
            Label::Caribbean => "Caribbean",
            Label::Lavender => "Lavender",
            Label::Cerulean => "Cerulean",
            Label::Forest => "Forest",
            Label::Rose => "Rose",
            Label::Mango => "Mango",
            Label::Purple => "Purple",
            Label::Blue => "Blue",
            Label::Teal => "Teal",
            Label::Magenta => "Magenta",
            Label::Tan => "Tan",
            Label::Green => "Green",
            Label::Brown => "Brown",
            Label::Yellow => "Yellow",
        }
    }

    /// The label with this display name (compared without case).
    pub fn from_name(s: &str) -> Option<Label> {
        Self::ALL.iter().copied().find(|l| l.name().eq_ignore_ascii_case(s))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MarkerKind {
    #[default]
    Comment,
    Chapter,
    Segmentation,
    WebLink,
    FlashCue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Marker {
    pub id: u64,
    pub start: Tick,
    pub duration: Tick,
    pub name: String,
    pub comment: String,
    pub kind: MarkerKind,
    pub color: Label,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackKind {
    #[default]
    Video,
    Audio,
}

/// An audio track's channel layout.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioChannels {
    Mono,
    #[default]
    Stereo,
    Surround51,
    /// As many channels as the clips have.
    Adaptive,
}

impl AudioChannels {
    /// How many channels the layout has (an adaptive track counts as stereo).
    pub fn count(self) -> u32 {
        match self {
            AudioChannels::Mono => 1,
            AudioChannels::Surround51 => 6,
            AudioChannels::Stereo | AudioChannels::Adaptive => 2,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EffectKind {
    #[default]
    Video,
    Audio,
    VideoTransition,
    AudioTransition,
}

/// An effect as the kit describes it: what a format needs to write it, and what a reader found.
#[derive(Clone, Debug, PartialEq)]
pub struct Effect {
    /// The kit's effect id.
    pub id: String,
    /// The display name.
    pub name: String,
    /// The folder path of the effect in the kit, for example `["Video Effects", "Blur"]`.
    pub category: Vec<String>,
    pub kind: EffectKind,
    pub enabled: bool,
    /// Every parameter, in the kit's order.
    pub params: Vec<Param>,
    /// The kit's own data, which the formats do not interpret.
    pub ext: Option<serde_json::Value>,
}

impl Effect {
    pub fn param(&self, id: &str) -> Option<&Param> {
        self.params.iter().find(|p| p.id == id)
    }

    pub fn param_mut(&mut self, id: &str) -> Option<&mut Param> {
        self.params.iter_mut().find(|p| p.id == id)
    }
}

/// How a clip's layer combines with the layers below it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    #[default]
    Normal,
    Dissolve,
    Darken,
    Multiply,
    ColorBurn,
    LinearBurn,
    DarkerColor,
    Lighten,
    Screen,
    ColorDodge,
    LinearDodge,
    LighterColor,
    Overlay,
    SoftLight,
    HardLight,
    VividLight,
    LinearLight,
    PinLight,
    HardMix,
    Difference,
    Exclusion,
    Subtract,
    Divide,
    Hue,
    Saturation,
    Color,
    Luminosity,
}

impl BlendMode {
    /// The display name, for example `Linear Dodge (Add)`.
    pub fn label(self) -> &'static str {
        match self {
            BlendMode::Normal => "Normal",
            BlendMode::Dissolve => "Dissolve",
            BlendMode::Darken => "Darken",
            BlendMode::Multiply => "Multiply",
            BlendMode::ColorBurn => "Color Burn",
            BlendMode::LinearBurn => "Linear Burn",
            BlendMode::DarkerColor => "Darker Color",
            BlendMode::Lighten => "Lighten",
            BlendMode::Screen => "Screen",
            BlendMode::ColorDodge => "Color Dodge",
            BlendMode::LinearDodge => "Linear Dodge (Add)",
            BlendMode::LighterColor => "Lighter Color",
            BlendMode::Overlay => "Overlay",
            BlendMode::SoftLight => "Soft Light",
            BlendMode::HardLight => "Hard Light",
            BlendMode::VividLight => "Vivid Light",
            BlendMode::LinearLight => "Linear Light",
            BlendMode::PinLight => "Pin Light",
            BlendMode::HardMix => "Hard Mix",
            BlendMode::Difference => "Difference",
            BlendMode::Exclusion => "Exclusion",
            BlendMode::Subtract => "Subtract",
            BlendMode::Divide => "Divide",
            BlendMode::Hue => "Hue",
            BlendMode::Saturation => "Saturation",
            BlendMode::Color => "Color",
            BlendMode::Luminosity => "Luminosity",
        }
    }

    /// The blend mode with this display name (compared without case).
    pub fn from_label(s: &str) -> Option<BlendMode> {
        Self::ALL.iter().copied().find(|b| b.label().eq_ignore_ascii_case(s))
    }

    pub const ALL: [BlendMode; 27] = [
        BlendMode::Normal,
        BlendMode::Dissolve,
        BlendMode::Darken,
        BlendMode::Multiply,
        BlendMode::ColorBurn,
        BlendMode::LinearBurn,
        BlendMode::DarkerColor,
        BlendMode::Lighten,
        BlendMode::Screen,
        BlendMode::ColorDodge,
        BlendMode::LinearDodge,
        BlendMode::LighterColor,
        BlendMode::Overlay,
        BlendMode::SoftLight,
        BlendMode::HardLight,
        BlendMode::VividLight,
        BlendMode::LinearLight,
        BlendMode::PinLight,
        BlendMode::HardMix,
        BlendMode::Difference,
        BlendMode::Exclusion,
        BlendMode::Subtract,
        BlendMode::Divide,
        BlendMode::Hue,
        BlendMode::Saturation,
        BlendMode::Color,
        BlendMode::Luminosity,
    ];
}

/// Where a wipe starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WipeFrom {
    North,
    East,
    South,
    West,
}

/// The transitions the formats define. A kit names the one each of its transitions is; a reader
/// gives the one a document's name or type stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StandardTransition {
    /// A video cross dissolve (the SMPTE dissolve).
    CrossDissolve,
    /// A dissolve in linear light.
    FilmDissolve,
    AdditiveDissolve,
    NonAdditiveDissolve,
    DipToBlack,
    /// A linear edge wipe, from one side.
    Wipe(WipeFrom),
    /// An audio crossfade at constant power (+3 dB at the middle).
    ConstantPower,
    /// An audio crossfade at constant gain (0 dB).
    ConstantGain,
    ExponentialFade,
}

impl StandardTransition {
    /// Whether this is one of the dissolves and audio crossfades.
    pub fn is_dissolve(self) -> bool {
        !matches!(self, StandardTransition::DipToBlack | StandardTransition::Wipe(_))
    }

    /// The standard transition a document's transition name stands for (compared without case),
    /// on a video track or an audio track. `None`: the name is not one of them.
    pub fn from_alias(name: &str, audio: bool) -> Option<StandardTransition> {
        Some(match name.trim().to_ascii_lowercase().as_str() {
            "dissolve" | "cross dissolve" | "smpte_dissolve" | "d" | "crossdissolve" => {
                if audio {
                    StandardTransition::ConstantPower
                } else {
                    StandardTransition::CrossDissolve
                }
            }
            "cross fade (+3db)" | "cross fade +3db" | "crossfade (+3db)" | "cross fade" => StandardTransition::ConstantPower,
            "cross fade (0db)" | "cross fade 0db" | "crossfade (0db)" => StandardTransition::ConstantGain,
            "dip to color dissolve" | "fade in fade out dissolve" | "fade to color" => StandardTransition::DipToBlack,
            "edge wipe" | "wipe" | "smpte_wipe" => StandardTransition::Wipe(WipeFrom::West),
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitionAlign {
    #[default]
    CenterAtCut,
    StartAtCut,
    EndAtCut,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Transition {
    pub id: u64,
    pub effect: Effect,
    /// The standard transition the effect is, if it is one.
    pub standard: Option<StandardTransition>,
    /// Timeline range the transition covers.
    pub start: Tick,
    pub duration: Tick,
    /// The outgoing clip (left) and the incoming clip (right); one may be absent (a fade from or
    /// to nothing).
    pub from: Option<u64>,
    pub to: Option<u64>,
    pub align: TransitionAlign,
    pub reverse: bool,
    /// The kit's own data, which the formats do not interpret.
    pub ext: Option<serde_json::Value>,
}

impl Transition {
    pub fn end(&self) -> Tick {
        self.start + self.duration
    }
}

// ---------------------------------------------------------------------------------------------
// Clips and tracks
// ---------------------------------------------------------------------------------------------

/// A clip's transform: position and origin in pixels, scale as a ratio (1 = 100 %), rotation in
/// degrees.
#[derive(Clone, Debug, PartialEq)]
pub struct Transform {
    /// Whether the transform applies.
    pub enabled: bool,
    /// The layer's position in the frame (a point; automatic: the frame centre).
    pub position: Property,
    pub scale: Property,
    /// The horizontal scale when `uniform_scale` is off.
    pub scale_width: Property,
    pub uniform_scale: bool,
    pub rotation: Property,
    /// The point of the source the layer scales and rotates about (automatic: the source centre).
    pub origin: Property,
    /// Vertical softening against interlace flicker, 0..1.
    pub anti_flicker: Property,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            enabled: true,
            position: Property::new(Value::Point(Point::AUTO)),
            scale: Property::number(1.0),
            scale_width: Property::number(1.0),
            uniform_scale: true,
            rotation: Property::number(0.0),
            origin: Property::new(Value::Point(Point::AUTO)),
            anti_flicker: Property::number(0.0),
        }
    }
}

impl Transform {
    /// Whether any member differs from the default.
    pub fn is_modified(&self) -> bool {
        let d = Transform::default();
        !self.enabled
            || !self.uniform_scale
            || self.position.differs_from(&d.position.value)
            || self.scale.differs_from(&d.scale.value)
            || self.scale_width.differs_from(&d.scale_width.value)
            || self.rotation.differs_from(&d.rotation.value)
            || self.origin.differs_from(&d.origin.value)
            || self.anti_flicker.differs_from(&d.anti_flicker.value)
    }
}

/// Which of a clip's fixed effects apply (the transform has its own switch). One that is off keeps
/// its values, which do not show or sound until it is on again ([`Clip::applied`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FixedEnabled {
    /// The opacity and the blend mode.
    pub opacity: bool,
    pub time_remap: bool,
    pub volume: bool,
    pub channel_volume: bool,
    pub pan: bool,
}

impl Default for FixedEnabled {
    fn default() -> Self {
        Self { opacity: true, time_remap: true, volume: true, channel_volume: true, pan: true }
    }
}

/// A clip on a track.
#[derive(Clone, Debug, PartialEq)]
pub struct Clip {
    pub id: u64,
    /// The item it plays: media, a sequence (a nested sequence), or an item no format carries.
    pub item: u64,
    pub name: String,
    pub label: Label,
    /// Timeline start.
    pub start: Tick,
    pub duration: Tick,
    /// Media time at `start`.
    pub source_in: Tick,
    /// Playback speed (1 = normal); its sign is not the direction, `reverse` is.
    pub speed: f64,
    pub reverse: bool,
    pub enabled: bool,
    /// Clips with the same link id are linked (picture and its sound).
    pub link: Option<u64>,
    /// Clips with the same group id are grouped.
    pub group: Option<u64>,
    /// A frame held over the whole clip (media time).
    pub frame_hold: Option<Tick>,
    pub transform: Transform,
    /// 0..1.
    pub opacity: Property,
    pub blend: BlendMode,
    /// Speed over time, when the clip's speed changes (1 = normal).
    pub time_remap: Property,
    /// Volume in dB (0 = unchanged).
    pub volume: Property,
    /// Left and right channel volume in dB.
    pub channel_volume: [Property; 2],
    /// Pan or balance, -1 (left) to 1 (right).
    pub pan: Property,
    /// Clip gain in dB, before the volume.
    pub gain: f64,
    /// Which of the fixed effects above apply.
    pub fixed_enabled: FixedEnabled,
    /// The picture is scaled to fit the sequence frame.
    pub scale_to_frame: bool,
    /// The effects applied, in order (the fixed properties above are not in it).
    pub effects: Vec<Effect>,
    pub markers: Vec<Marker>,
    /// The source channels the clip plays (empty: the track's layout from the first channel).
    pub source_channels: Vec<u16>,
    /// The kit's own data, which the formats do not interpret.
    pub ext: Option<serde_json::Value>,
}

impl Clip {
    /// A clip with every property at its default.
    pub fn new(id: u64, item: u64, name: &str, label: Label, start: Tick, duration: Tick, source_in: Tick) -> Clip {
        Clip {
            id,
            item,
            name: name.to_string(),
            label,
            start,
            duration,
            source_in,
            speed: 1.0,
            reverse: false,
            enabled: true,
            link: None,
            group: None,
            frame_hold: None,
            transform: Transform::default(),
            opacity: Property::number(1.0),
            blend: BlendMode::Normal,
            time_remap: Property::number(1.0),
            volume: Property::number(0.0),
            channel_volume: [Property::number(0.0), Property::number(0.0)],
            pan: Property::number(0.0),
            gain: 0.0,
            fixed_enabled: FixedEnabled::default(),
            scale_to_frame: false,
            effects: Vec::new(),
            markers: Vec::new(),
            source_channels: Vec::new(),
            ext: None,
        }
    }

    pub fn end(&self) -> Tick {
        self.start + self.duration
    }

    /// The clip as it shows and sounds: a fixed effect that is off is at its default. For a reader
    /// or a format that has no place for the switch.
    pub fn applied(&self) -> Clip {
        let mut c = self.clone();
        let d = Clip::new(0, 0, "", self.label, Tick::ZERO, Tick::ZERO, Tick::ZERO);
        let on = std::mem::take(&mut c.fixed_enabled);
        if !c.transform.enabled {
            c.transform = d.transform;
        }
        if !on.opacity {
            (c.opacity, c.blend) = (d.opacity, d.blend);
        }
        if !on.time_remap {
            c.time_remap = d.time_remap;
        }
        if !on.volume {
            c.volume = d.volume;
        }
        if !on.channel_volume {
            c.channel_volume = d.channel_volume;
        }
        if !on.pan {
            c.pan = d.pan;
        }
        c
    }

    /// Media time at the clip's end.
    pub fn source_out(&self) -> Tick {
        self.source_in + Tick((self.duration.0 as f64 * self.speed.abs()).round() as i64)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Track {
    pub id: u64,
    pub kind: TrackKind,
    pub name: String,
    /// Sorted by start; clips do not overlap.
    pub clips: Vec<Clip>,
    /// Sorted by start.
    pub transitions: Vec<Transition>,
    pub enabled: bool,
    pub locked: bool,
    /// The track's sound is silenced; its picture, if it has one, still shows (`enabled` hides it).
    pub muted: bool,
    pub channels: AudioChannels,
    /// Track volume in dB (0 = unchanged), after the clips' own.
    pub volume: f64,
    /// The kit's own data, which the formats do not interpret.
    pub ext: Option<serde_json::Value>,
}

impl Track {
    pub fn new(id: u64, kind: TrackKind, name: String) -> Track {
        Track {
            id,
            kind,
            name,
            clips: Vec::new(),
            transitions: Vec::new(),
            enabled: true,
            locked: false,
            muted: false,
            channels: AudioChannels::default(),
            volume: 0.0,
            ext: None,
        }
    }

    pub fn sort(&mut self) {
        self.clips.sort_by_key(|c| c.start);
        self.transitions.sort_by_key(|t| t.start);
    }

    /// The end of the last clip.
    pub fn end(&self) -> Tick {
        self.clips.iter().map(Clip::end).max().unwrap_or(Tick::ZERO)
    }
}

// ---------------------------------------------------------------------------------------------
// Sequences, media, items, bins
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Sequence {
    pub width: u32,
    pub height: u32,
    pub frame_rate: FrameRate,
    /// Pixel aspect ratio.
    pub par: (u32, u32),
    pub sample_rate: u32,
    /// Timecode counts drop-frame (only at rates that have it).
    pub drop_frame: bool,
    /// The first frame's timecode, in frames at `frame_rate`.
    pub start_timecode: i64,
    pub video_tracks: Vec<Track>,
    pub audio_tracks: Vec<Track>,
    pub markers: Vec<Marker>,
    /// The sequence's length when it is more than its tracks' (the kit has content the formats do
    /// not carry, such as captions, beyond the last clip).
    pub extent: Option<Tick>,
    /// The kit's own data, which the formats do not interpret.
    pub ext: Option<serde_json::Value>,
}

impl Sequence {
    /// An empty sequence; `drop_frame` holds only at a rate that has drop-frame timecode.
    pub fn new(width: u32, height: u32, frame_rate: FrameRate, drop_frame: bool) -> Sequence {
        Sequence {
            width,
            height,
            frame_rate,
            par: (1, 1),
            sample_rate: 48_000,
            drop_frame: drop_frame && frame_rate.supports_drop_frame(),
            start_timecode: 0,
            video_tracks: Vec::new(),
            audio_tracks: Vec::new(),
            markers: Vec::new(),
            extent: None,
            ext: None,
        }
    }

    /// The end of the last clip, or the extent when it is later.
    pub fn duration(&self) -> Tick {
        let clips = self.all_tracks().map(Track::end).max().unwrap_or(Tick::ZERO);
        clips.max(self.extent.unwrap_or(Tick::ZERO))
    }

    pub fn tracks(&self, kind: TrackKind) -> &Vec<Track> {
        match kind {
            TrackKind::Video => &self.video_tracks,
            TrackKind::Audio => &self.audio_tracks,
        }
    }

    pub fn tracks_mut(&mut self, kind: TrackKind) -> &mut Vec<Track> {
        match kind {
            TrackKind::Video => &mut self.video_tracks,
            TrackKind::Audio => &mut self.audio_tracks,
        }
    }

    pub fn all_tracks(&self) -> impl Iterator<Item = &Track> {
        self.video_tracks.iter().chain(self.audio_tracks.iter())
    }

    pub fn all_tracks_mut(&mut self) -> impl Iterator<Item = &mut Track> {
        self.video_tracks.iter_mut().chain(self.audio_tracks.iter_mut())
    }

    /// A clip anywhere in the sequence.
    pub fn find_clip_mut(&mut self, id: u64) -> Option<&mut Clip> {
        self.all_tracks_mut().find_map(|t| t.clips.iter_mut().find(|c| c.id == id))
    }
}

/// Where media comes from.
#[derive(Clone, Debug, PartialEq)]
pub enum MediaSource {
    /// A file (an absolute path, or one relative to the document).
    File { path: String },
    /// Synthetic media.
    Generator(Generator),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Media {
    pub source: MediaSource,
    pub info: MediaInfo,
    /// The frame rate the media is played at, when it is not the file's.
    pub interpreted_rate: Option<FrameRate>,
    pub markers: Vec<Marker>,
    /// The file is missing.
    pub offline: bool,
    /// The tape (reel) the media was recorded on, when a document names one.
    pub tape: Option<String>,
}

impl Media {
    pub fn new(source: MediaSource, info: MediaInfo) -> Media {
        Media { source, info, interpreted_rate: None, markers: Vec::new(), offline: false, tape: None }
    }

    pub fn frame_rate(&self) -> FrameRate {
        self.interpreted_rate.unwrap_or_else(|| self.info.frame_rate())
    }

    /// The file path, if the media is a file.
    pub fn path(&self) -> Option<&str> {
        match &self.source {
            MediaSource::File { path } => Some(path),
            MediaSource::Generator(_) => None,
        }
    }

    pub fn generator(&self) -> Option<&Generator> {
        match &self.source {
            MediaSource::Generator(g) => Some(g),
            MediaSource::File { .. } => None,
        }
    }
}

/// An item no interchange format carries; a clip of one is named in the export's report.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Uncarried {
    /// A graphic (a title).
    Graphic,
    AdjustmentLayer,
}

impl Uncarried {
    /// How a report names a clip of it: `graphic clip`, `adjustment layer`.
    pub fn clip_noun(self) -> &'static str {
        match self {
            Uncarried::Graphic => "graphic clip",
            Uncarried::AdjustmentLayer => "adjustment layer",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::large_enum_variant)]
pub enum ItemKind {
    Media(Media),
    Sequence(Box<Sequence>),
    Uncarried { kind: Uncarried, duration: Tick, frame_rate: FrameRate },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: u64,
    pub name: String,
    pub label: Label,
    pub kind: ItemKind,
}

impl Item {
    pub fn duration(&self) -> Tick {
        match &self.kind {
            ItemKind::Media(m) => m.info.duration,
            ItemKind::Sequence(s) => s.duration(),
            ItemKind::Uncarried { duration, .. } => *duration,
        }
    }

    pub fn as_media(&self) -> Option<&Media> {
        match &self.kind {
            ItemKind::Media(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_media_mut(&mut self) -> Option<&mut Media> {
        match &mut self.kind {
            ItemKind::Media(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_sequence(&self) -> Option<&Sequence> {
        match &self.kind {
            ItemKind::Sequence(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_sequence_mut(&mut self) -> Option<&mut Sequence> {
        match &mut self.kind {
            ItemKind::Sequence(s) => Some(s),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum BinEntry {
    Item(u64),
    Bin(Bin),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bin {
    pub id: u64,
    pub name: String,
    pub children: Vec<BinEntry>,
}

impl Bin {
    pub fn find_bin_mut(&mut self, id: u64) -> Option<&mut Bin> {
        if self.id == id {
            return Some(self);
        }
        self.children.iter_mut().find_map(|c| match c {
            BinEntry::Bin(b) => b.find_bin_mut(id),
            BinEntry::Item(_) => None,
        })
    }

    /// The bin that holds `item` directly.
    pub fn parent_of(&self, item: u64) -> Option<u64> {
        if self.children.iter().any(|c| matches!(c, BinEntry::Item(i) if *i == item)) {
            return Some(self.id);
        }
        self.children.iter().find_map(|c| match c {
            BinEntry::Bin(b) => b.parent_of(item),
            BinEntry::Item(_) => None,
        })
    }

    fn remove_item(&mut self, item: u64) {
        self.children.retain(|c| !matches!(c, BinEntry::Item(i) if *i == item));
        for c in &mut self.children {
            if let BinEntry::Bin(b) = c {
                b.remove_item(item);
            }
        }
    }
}

/// A fragment of an editing project.
#[derive(Clone, Debug, PartialEq)]
pub struct Timeline {
    pub name: String,
    /// The root bin (id 0).
    pub root: Bin,
    pub items: BTreeMap<u64, Item>,
    /// The top-level sequences, in document order (a reader fills it).
    pub sequences: Vec<u64>,
    /// The next id [`Timeline::alloc_id`] gives.
    pub next_id: u64,
}

impl Timeline {
    pub fn new(name: &str) -> Timeline {
        Timeline {
            name: name.to_string(),
            root: Bin { id: 0, name: name.to_string(), children: Vec::new() },
            items: BTreeMap::new(),
            sequences: Vec::new(),
            next_id: 1,
        }
    }

    pub fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// Add an item to a bin (the root when `bin` is none or not found).
    pub fn add_item(&mut self, name: &str, label: Label, kind: ItemKind, bin: Option<u64>) -> u64 {
        let id = self.alloc_id();
        self.items.insert(id, Item { id, name: name.to_string(), label, kind });
        match bin.and_then(|b| self.root.find_bin_mut(b)) {
            Some(b) => b.children.push(BinEntry::Item(id)),
            None => self.root.children.push(BinEntry::Item(id)),
        }
        id
    }

    /// Add a bin to a bin (the root when `parent` is none or not found).
    pub fn add_bin(&mut self, name: &str, parent: Option<u64>) -> u64 {
        let id = self.alloc_id();
        let bin = Bin { id, name: name.to_string(), children: Vec::new() };
        match parent.and_then(|p| self.root.find_bin_mut(p)) {
            Some(p) => p.children.push(BinEntry::Bin(bin)),
            None => self.root.children.push(BinEntry::Bin(bin)),
        }
        id
    }

    /// Move items into a bin (the root when `bin` is none or not found).
    pub fn move_to_bin(&mut self, items: &[u64], bin: Option<u64>) {
        for &i in items {
            self.root.remove_item(i);
            match bin.and_then(|b| self.root.find_bin_mut(b)) {
                Some(b) => b.children.push(BinEntry::Item(i)),
                None => self.root.children.push(BinEntry::Item(i)),
            }
        }
    }

    pub fn item(&self, id: u64) -> Option<&Item> {
        self.items.get(&id)
    }

    pub fn item_mut(&mut self, id: u64) -> Option<&mut Item> {
        self.items.get_mut(&id)
    }

    pub fn sequence(&self, id: u64) -> Option<&Sequence> {
        self.item(id)?.as_sequence()
    }

    pub fn sequence_mut(&mut self, id: u64) -> Option<&mut Sequence> {
        self.item_mut(id)?.as_sequence_mut()
    }

    pub fn media(&self, id: u64) -> Option<&Media> {
        self.item(id)?.as_media()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_count_from_one_in_the_order_they_are_given() {
        let mut t = Timeline::new("t");
        let bin = t.add_bin("Media", None);
        let seq = t.add_item("S", Label::Forest, ItemKind::Sequence(Box::new(Sequence::new(1920, 1080, FrameRate::FPS_24, false))), Some(bin));
        assert_eq!((bin, seq, t.alloc_id(), t.next_id), (1, 2, 3, 4));
        assert_eq!(t.root.parent_of(seq), Some(bin));
        t.move_to_bin(&[seq], None);
        assert_eq!(t.root.parent_of(seq), Some(0));
    }

    #[test]
    fn a_sequence_lasts_to_its_extent() {
        let mut s = Sequence::new(1920, 1080, FrameRate::FPS_24, true);
        assert!(!s.drop_frame, "24 fps has no drop-frame timecode");
        let mut v = Track::new(1, TrackKind::Video, "V1".into());
        v.clips.push(Clip::new(2, 3, "c", Label::Iris, Tick(10), Tick(5), Tick::ZERO));
        s.video_tracks.push(v);
        assert_eq!(s.duration(), Tick(15));
        s.extent = Some(Tick(40));
        assert_eq!(s.duration(), Tick(40));
    }

    #[test]
    fn blend_modes_by_label() {
        assert_eq!(BlendMode::from_label("linear dodge (add)"), Some(BlendMode::LinearDodge));
        assert_eq!(BlendMode::LinearDodge.label(), "Linear Dodge (Add)");
        assert!(BlendMode::ALL.iter().all(|b| BlendMode::from_label(b.label()) == Some(*b)));
        assert_eq!(BlendMode::from_label("Plus"), None);
    }

    #[test]
    fn transition_aliases() {
        assert_eq!(StandardTransition::from_alias(" Cross Dissolve ", false), Some(StandardTransition::CrossDissolve));
        assert_eq!(StandardTransition::from_alias("dissolve", true), Some(StandardTransition::ConstantPower));
        assert_eq!(StandardTransition::from_alias("Cross Fade (0dB)", true), Some(StandardTransition::ConstantGain));
        assert_eq!(StandardTransition::from_alias("SMPTE_Wipe", false), Some(StandardTransition::Wipe(WipeFrom::West)));
        assert_eq!(StandardTransition::from_alias("Page Peel", false), None);
        assert!(StandardTransition::ExponentialFade.is_dissolve() && !StandardTransition::DipToBlack.is_dissolve());
    }

    #[test]
    fn the_transform_is_modified_once_a_member_leaves_its_default() {
        let mut t = Transform::default();
        assert!(!t.is_modified());
        t.rotation = Property::number(15.0);
        assert!(t.is_modified());
        let t = Transform { uniform_scale: false, ..Transform::default() };
        assert!(t.is_modified());
    }
}
