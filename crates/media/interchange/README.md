# kition-media-interchange

Timeline interchange: CMX 3600 EDL, Final Cut Pro 7 XML (xmeml), FCPXML, OpenTimelineIO, AAF and
OMF import and export, on the neutral timeline of [`kition-media-timeline`](../timeline/README.md).
No file I/O: media references are strings and audio essence is supplied by the caller.

## Using it

A kit maps its document to a `Timeline` (keeping its own ids) and calls `export`; it calls
`import` and maps the `Timeline` it gets (ids counted from 1 in document order) back to its
document. Both take the kit's `Producer` (the product name, the key it uses in documents, its
version), which the formats write where they name a product and which a reader recognises; a
reader also takes the kit's `Catalog`, which says what an effect or transition a document names is
in the kit. Unsupported features never fail an import or an export: they go into the `Report`.

```rust
let (bytes, report) = kition_media_interchange::export(&timeline, sequence_id, Format::Fcpxml, &ExportOptions::default(), &producer)?;
let (timeline, report) = kition_media_interchange::import(&bytes, Format::Fcpxml, Some(base_dir), &producer, &catalog)?;
```

## Specifications

Written from public specifications. Where a specification leaves a layout open (how a nested
sequence is written, how several video tracks share a slot), the layouts below are the ones these
writers write and these readers read.

| Format | Document | Edition | Used for |
|---|---|---|---|
| AAF | AMWA *AAF Object Specification* | v1.1 (2005) | classes, properties (ids shared with SMPTE ST 377-1 local tags), mob / slot / segment model, sequences and transitions, operation groups, parameters, definitions, descriptors, locators, essence data |
| AAF | AMWA *AAF Low-Level Container Specification* | v1.0.1 | objects as structured storages, `properties` streams, stored forms, strong / weak reference collections and their index streams, `referenced properties` |
| AAF | AMWA *AAF Edit Protocol* | v1.0 (AMWA AS-01) | top-level composition, mob chains (composition → master → file → physical source), operation definitions (dissolve, fade to black, audio gain / dissolve), usage codes |
| AAF | SMPTE RP 224 / RP 210 registers | — | data definition, class and type labels |
| AAF | Microsoft [MS-CFB] | rev. 10.0 | the container, see [`kition-media-cfb`](../cfb/README.md) |
| OMF | Avid *OMF Interchange Specification* | Version 2.0 (1997) | classes (`HEAD`, `CMOB`, `MMOB`, `SMOB`, `MSLT`, `TRKD`, `SEQU`, `SCLP`, `FILL`, `TRAN`, `EFFE`, `ESLT`, `CVAL`, `VVAL`, `TCCP`, `WAVD`, `AIFD`, `WAVE`, `AIFC`, locators), property and type names |
| OMF | Apple *Bento Specification* | revision 1.0d5 | container label, TOC encoding, objects / properties / types, references |
| WAVE / AIFF | Microsoft RIFF WAVE; Apple AIFF 1.3 | — | embedded and separate audio files |

The other formats' editions are listed in the module docs (`edl`, `fcp7`, `fcpxml`, `otio`).

## AAF and OMF

`comp` holds a format-neutral mob-style model (compositions of slots whose sequences of fillers,
source clips and overlapping transitions reference media through master and file source mobs).
`aaf` and `omf` serialise it; both import back into the same model and from there into timeline
sequences and media. Mapping details (what each timeline feature becomes) are in the `aaf` and
`omf` module docs. Times are kept in ticks in the model; compositions use the sequence frame rate
for picture and the sample rate for sound slots, so audio edits are sample-exact.

Embedded / consolidated audio (`essence`): `audio_needs` lists the media ranges an export
references (per media item or per clip, with handles); the caller decodes or renders them and
passes `AudioEssence` (embedded PCM or a written file) back in `MediaOptions`.

Not represented: speed changes and frame holds (exported at 100 % with a report entry),
graphics and synthetic media (gaps), video effects other than transitions, clip
markers (written to the master mob, so they come back as media markers), OMF video and markers.

## Nested sequences

A nested sequence is written in each format as follows.

| Format | Written as | On import |
|---|---|---|
| FCP7 XML | a clip item holding the nested `<sequence>` (by id after the first use) | a sequence the clips use |
| FCPXML | a `ref-clip` to a `media` resource holding the sequence | a sequence the clips use |
| OTIO | a `Stack` inside the track | a sequence the clips use |
| EDL | one event: reel `AX` in every reel mode, the nested sequence's name as the clip name, its own time as source timecode (the report says the nest's edit is not in the EDL) | an ordinary clip of that name |
| AAF | a composition mob of its own (not tagged top-level); the nest's clips are source clips that point at it, at its first track of their kind. With embedded or consolidated audio the media inside the nest is prepared too (`NestNeeds::Inside`) | a sequence the clips use, read once however many clips use it |
| OMF | the nested sequence's sound, mixed by the caller with what is on the clip (`NestNeeds::Render`), as one clip named after the sequence. Without that essence: a gap, and the report names the sequence | media in the document |

A sequence that claims to be inside itself (a damaged project or file) is a gap with a report
entry in both directions; nothing recurses without a bound.

The AAF reader also accepts another layout of a composition: all video tracks in ONE slot
(a nested scope with a segment per track, lowest first), and "top-level" tagged on nested
compositions too (the top-level ones are those no other composition uses).

## Graphics and adjustment layers

No format here has an equivalent of a graphic (title) clip or an adjustment layer (an item the
timeline marks `Uncarried`), and none of the exports brings one back. Each such clip is named in
the export `Report` as a warning (`graphic clip "Title" at frame 48 …`, one line per clip), with
what was written instead:

| Format | Written as | On import |
|---|---|---|
| FCP7 XML | a clip item without media (its effects as the producer's filter ids) | not read back; the import report names the skipped clip item |
| FCPXML | a clip without media | not read back |
| OTIO | a clip with a `MissingReference` (the producer's data in its metadata) | offline media |
| EDL | an ordinary event with the reel the reel mode gives | an ordinary clip |
| AAF | a gap | nothing |

OMF carries no video at all.

## OpenTimelineIO metadata

What OpenTimelineIO has no schema for is written in each object's `metadata`, in two places:

- `metadata.kition-timeline`: the members the timeline types. They belong to no product, and every
  kit reads them, so a clip's size, transform or level survives from one kit to another.
- `metadata.<namespace>` of the producer: what only that product understands, which only it reads.
  This is its item ids, its effect descriptions, and each object's `ext` (the producer's own data,
  which this crate does not interpret), written as it is under the member `ext` and read back as it
  was. An object without any of these has no such namespace.

| OTIO object | Typed members, under `kition-timeline` |
|---|---|
| `Timeline` (and a nested `Stack`) | `label`, `start_timecode` (frames), `width`, `height`, `frame_rate` (`{numerator, denominator}`), `par` (`[n, d]`), `sample_rate`, `drop_frame`, `extent_ticks` (when the sequence has an extent); a nested `Stack` has the clip that plays it under `clip` |
| `Track` | `locked`, `muted` (its sound is silenced), `channels`, `volume_db` |
| `Clip` | `label`, `link`, `group`, `gain_db`, `scale_to_frame`, `source_in_ticks`, `duration_ticks`; the fixed properties `transform` (`enabled`, `position`, `scale`, `scale_width`, `uniform_scale`, `rotation`, `origin`, `anti_flicker`), `opacity`, `blend`, `time_remap`, `volume_db`, `channel_volume_db` (`[left, right]`), `pan`, `fixed_enabled` (`false` under `opacity`, `time_remap`, `volume`, `channel_volume` or `pan` when that one is switched off; `opacity` is the blend mode's switch too), and `source_channels`, each only when it is not at its default |
| `FreezeFrame` | `hold` (ticks) |
| `Transition` | `align`, `reverse`, `standard` and, for a wipe, `wipe_from` |
| media references | `label`, `info`, `offline`; a generator also `generator` |
| `Marker` | `kind`, `label`, `start_ticks`, `duration_ticks` |

| OTIO object | The producer's own members, under its namespace, beside `ext` |
|---|---|
| `Timeline`, a nested `Stack`, media references | `item`; a nested `Stack` has the `ext` of the clip that plays it under `clip` |
| `Effect` (one per clip effect, after any time warp; `effect_name` is the effect id) | `effect`: the description |
| `Transition` | `effect`: the description |

A property is `{"value": V}`, with `"keyframes"` when it is animated: each `{"time": ticks,
"value": V, "interpolation", "out_influence", "in_influence"}` (media time, as
`source_in_ticks` is). A value `V` is an object with one member naming its kind: `{"number": 0.5}`,
`{"point": [x, y]}` (`null` for an automatic coordinate), `{"color": [r, g, b, a]}`,
`{"bool": true}`, `{"choice": {"word", "options"}}`, `{"text": "…"}`, `{"curve": [[x, y], …]}`; a
value no format carries is `null`. An effect description is `{"id", "name", "category", "kind",
"enabled", "params": [{"id", "label", "default": V, "value": property}]}` and its `ext`. A
transition the producer described is read back as described; another kit's is the reader's own for
its `standard`; any other is what its name stands for in the reader's catalogue. Another kit's
effect is reported and left out. A nested sequence is one item however often it is played: by its
producer's `item`, or, for another reader, by its name, settings and content.

A document of the older layout, with the typed members under a product's namespace and none under
`kition-timeline`, is read without them, and the report says so.

## Tests

The formats are tested through a kit's mapping: Kition Film's interchange tests (round trips of
every format at the broadcast rates, nested sequences, graphics and adjustment layers, AAF and OMF
structure against the specifications, embedded and consolidated audio, truncated and corrupted
files) run film projects through this crate. Here, `src/*` unit tests cover time and URL
conversions and `tests/timeline.rs` the timeline-level behaviour: ids kept and counted, typed
fixed properties, effect descriptions read through a catalogue, the producer in every format,
extension values in OpenTimelineIO, and every typed member of a clip (animated) and of a sequence
through OpenTimelineIO with no extension values,
and the typed members read by a kit that is not the document's producer.
