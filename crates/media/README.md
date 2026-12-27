# Media

Each directory builds a separate Rust crate named `kition-media-<directory>`. A kit that
only needs a container reader can depend on that crate alone. For playback, start with
[`codecs`](codecs/src/lib.rs). It selects the source, opens streams and manages seeking
and decoding. Editors own their timelines, rendering and export settings.

| Area | Crates |
|---|---|
| Shot assembly, frame streams, mixing and sample inspection | [assembly](assembly) |
| Embedded playback and posters | [playback](playback) |
| macOS AV1 thumbnails | [videotoolbox](videotoolbox) |
| Sources and playback | [codecs](codecs), [source](source) |
| Shared types and calculations | [time](time), [frame](frame), [color](color), [bitstream](bitstream) |
| Containers | [isobmff](isobmff), [matroska](matroska), [mpegts](mpegts), [mxf](mxf), [ogg](ogg) |
| Video codecs | [h264](h264), [hevc](hevc), [av1](av1), [vp9](vp9), [mpeg2v](mpeg2v), [apv](apv), [dnx](dnx), [prores](prores) |
| Additional video encoders | [h264enc](h264enc), [hevcenc](hevcenc), [av1enc](av1enc), [vp9enc](vp9enc) |
| Decoding the sound of any of them, for playback and export alike | [sound](sound) |
| Audio codecs and effects | [aac](aac), [ac3](ac3), [opus](opus), [opusenc](opusenc), [audio-dsp](audio-dsp) |
| Music: mixing, instruments, recordings, rendering a score, playing one while it is edited, in the browser too | [mixer](mixer), [synth](synth), [music](music), [music-worklet](music-worklet) |
| Edit timelines and their interchange formats (EDL, Final Cut Pro 7 XML, FCPXML, OpenTimelineIO, AAF, OMF) | [timeline](timeline), [interchange](interchange), [cfb](cfb) |
| Test utilities | [testkit](testkit) |

## Music in a WAV file

A WAV file of a piece can say where its beats are (`kition_media_source::music`). After its `data`
chunk come `cue ` and `LIST`/`adtl` chunks, which mark for any program where the sections start, and
a `kmus` chunk, which holds the piece's `kdm.MusicMap` exactly:

```json
{ "format": 1, "origin": 0, "map": { "tempos": [], "meters": [], "sections": [] } }
```

`origin` is where in the music the file's first sample is, in ticks. A reader finds the chunk
without reading the sound, and takes a file whose chunk is damaged or of another format as a
recording without music.

## What a file says of its writer

An encoder or a container writer that names itself in what it writes adds a number of its own,
`OUTPUT_REVISION`, never the package's version: the same input and settings then give the same
bytes from one release to the next. The commit that changes those bytes raises the number by one;
a release, a faster way to the same bytes or a change of the API does not. A test of the crate
compares a few short files with the hashes kept for the number in a file of its own
(`tests/expected/output-revision-<n>.txt`). That file does not change once it is there: other
output is a new number with a new file. `h264enc` and `mxf` have one; `matroska` writes a name
alone and the other crates write none. `tools/media-output.test.mjs` finds a crate that reads its
package's version.

Pin all SDK dependencies to the same commit. Each Rust type then has one definition throughout
the dependency graph.

## Checks

Run `cargo check -p 'kition-media-*' --all-targets` or select a single package with
`-p kition-media-<directory>`. Run the media tests with
`cargo test --release -p 'kition-media-*' --no-fail-fast`.

The Rust runtime works without the FFmpeg executable. Some tests use FFmpeg and ffprobe
to create fixtures and compare decoded samples. The shared test helpers accept
`KITION_MEDIA_FFMPEG`, `KITION_MEDIA_FFPROBE` and `KITION_MEDIA_FIXTURES_DIR`. Without the
tools, or with an FFmpeg that cannot make a fixture, such a test prints `SKIPPED` and passes;
with `KITION_MEDIA_REQUIRE_ORACLES=1` it fails, with what FFmpeg said. CI does so in the job
`media-oracles`, with one release of FFmpeg built from its source by `tools/media-ffmpeg.mjs`:
`node tools/media-oracles.mjs` runs the tests of the containers, APV, MPEG-2 and what `codecs`
opens, and fails when a test that compares with FFmpeg was not run. A new one is found by itself.
