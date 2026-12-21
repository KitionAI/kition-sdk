# kition-media-timeline

A neutral edit timeline: the model that the interchange formats
([`kition-media-interchange`](../interchange/README.md)) read and write, and that an editing kit maps
its own document to and from. No file I/O, no dependencies beyond the media time and source types.

## The model

A `Timeline` is a fragment of an editing project: a tree of `Bin`s, the `Item`s they hold (media,
sequences, and items no interchange format carries, such as titles and adjustment layers), and in
each `Sequence` video and audio `Track`s of `Clip`s, `Transition`s and `Marker`s.

- **Ids are the caller's** (`u64`). A kit exporting gives its own ids and the formats keep them; a
  reader counts ids from 1 in document order (`Timeline::alloc_id`), and the kit maps them to its
  own.
- **What the formats define is typed.** A clip's transform (position, scale, scale width, uniform
  scale, rotation, origin, anti-flicker), opacity, `BlendMode`, time remapping, volume, channel
  volume, pan and gain are members of `Clip`; a transition names the `StandardTransition` it is
  (`StandardTransition::from_alias` reads the names documents use).
- **Effects are descriptions, not a closed list.** An `Effect` carries the kit's id, display name,
  category path, kind, and its parameters (`Param`: id, label, default and value); a reader asks the
  kit's `Catalog` what an effect or transition it finds is.
- **Values are typed** (`Value`: number, point, colour, switch, choice by word, text, curve) and may
  be animated (`Property` with `Keyframe`s). A point coordinate that is NaN is automatic (the frame
  or the source centre).
- **What only the kit knows rides along**: sequences, tracks, clips, transitions and effects carry an
  `ext` JSON value that the formats do not interpret (OpenTimelineIO writes it in the producer's
  metadata and reads it back).
- `Producer` names the product that writes or reads a document.

## Keyframes

`Property::value_at` evaluates a property at a clip time: linear, hold, Bézier with influence
handles, automatic and continuous Bézier, ease in and ease out (a 1D cubic Bézier in normalized time
and value, `cubic_bezier_y_for_x`). Values that cannot interpolate (choices, text, switches) hold.

## Tests

`src/keyframe.rs` (interpolation, easing, holds, unchanged automatic points) and `src/lib.rs` (ids,
extents, transition aliases, blend mode labels, transform defaults).
