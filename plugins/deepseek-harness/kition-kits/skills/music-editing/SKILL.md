---
name: music-editing
description: "Create, inspect, edit and check a song (.kmusic) with the Kition Music kit's tools: tempo, time signature and key, sections, tracks, instruments, effects, sends, automation, patterns and their notes, clips, recordings from audio files, samplers, and MIDI files; `song.fit` makes the song last as long as a picture does. Use when the user asks to make, read, change, review or fix .kmusic files in this project."
---

<!-- Generated from kition-music agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`music_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`music_run` is `mcp__kition__kit_run`, `music_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__music_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Music kit

The Music kit writes songs (`.kmusic`): tempo, time signature and key, sections, tracks with an
instrument and effects, patterns of notes, recordings from audio files, and the clips that play them.
An agent can write a backing track from nothing, make it as long as a film needs, measure how it
sounds, and write it out as a WAV or a MIDI file.

<!-- agent-start -->
## Start here

Time is in **quarter notes** from the start of the song, or of the pattern for a note: a bar of 4/4 is
`4`, an eighth `0.5`, a triplet eighth `0.3333`. Only `song.fit` and `song.measure` take seconds. Name
things by the id you read: `track:…`, `pattern:…`.

A **pattern** holds notes; a **clip** plays it on a **track**, again and again when it is longer. Write one
to four bars and let the clip run.

1. `music_create` makes an empty song, `music_inspect {"path"}` reads one.
2. Write in one `music_run`: `as` names what a step makes, `"$name"` is its id in a later step. A step that
   fails undoes the whole run. Instruments that `preset.list` calls `recorded` play a real one.
3. `music_check`, and mend what it reports. `music_inspect` with `"preview": true` draws the song, and
   `song.measure` answers its loudness and balance. Numbers find faults; only a person hears if it is good.
4. `music_export` writes `.wav` or `.mid`.

```json
music_create {"path": "Morning.kmusic"}
music_run {"path": "Morning.kmusic", "steps": [
{"command": "song.setTempo", "params": {"tempos": [{"start": 0, "bpm": 100}]}},
{"command": "section.add", "params": {"name": "Intro", "start": 0, "duration": 16}},
{"command": "section.add", "params": {"name": "Main", "start": 16, "duration": 48}},
{"command": "track.add", "params": {"name": "Drums", "volume": -3, "instrument": {"kind": "acousticDrums"}}, "as": "drums"},
{"command": "track.add", "params": {"name": "Bass", "instrument": {"kind": "electricBass"}}, "as": "bass"},
{"command": "track.add", "params": {"name": "Keys", "instrument": {"kind": "piano"}}, "as": "keys"},
{"command": "track.add", "params": {"name": "Lead", "instrument": {"kind": "flute"}}, "as": "lead"},
{"command": "pattern.add", "params": {"name": "Beat", "duration": 2, "notes": [{"start": 0, "duration": 0.5, "pitch": 36}, {"start": 0.5, "duration": 0.5, "pitch": 42}, {"start": 1, "duration": 0.5, "pitch": 38}]}, "as": "beat"},
{"command": "pattern.add", "params": {"name": "Low", "duration": 8, "notes": [{"start": 0, "duration": 3, "pitch": 36}, {"start": 4, "duration": 3, "pitch": 33}]}, "as": "low"},
{"command": "pattern.add", "params": {"name": "Chords", "duration": 8, "notes": [{"start": 0, "duration": 4, "pitch": 60}, {"start": 0, "duration": 8, "pitch": 64}, {"start": 4, "duration": 4, "pitch": 57}]}, "as": "chords"},
{"command": "pattern.add", "params": {"name": "Tune", "duration": 8, "notes": [{"start": 0, "duration": 2, "pitch": 67}, {"start": 5, "duration": 2, "pitch": 72}]}, "as": "tune"},
{"command": "clip.add", "params": {"track": "$keys", "pattern": "$chords", "start": 0, "duration": 64}},
{"command": "clip.add", "params": {"track": "$drums", "pattern": "$beat", "start": 16, "duration": 48}},
{"command": "clip.add", "params": {"track": "$bass", "pattern": "$low", "start": 16, "duration": 48}},
{"command": "clip.add", "params": {"track": "$lead", "pattern": "$tune", "start": 32, "duration": 32}}
]}
music_check {"path": "Morning.kmusic"}
music_export {"path": "Morning.kmusic", "to": "Morning.wav"}
```

### When something is wrong

| The answer says | Do |
|---|---|
| clips of a track overlap | end the first earlier, or use another track |
| not on a bar line | whole bars: in 4/4 multiples of `4` |
| `kind` is one of … | take one it lists |
| takes … to … | stay in that range |
| what can change over time here … | the value is another object's: give the `id` it names |
| the length cannot be reached | take one it names |
<!-- /agent-start -->

## Tools

| Tool | Does |
|---|---|
| `music_inspect` | The song: tempos, time signatures, key, sections, tracks with instruments, effects, sends and clips, its patterns with how many notes they have, and its recordings; `preview: true` adds a picture |
| `music_check` | What is wrong with the song, as diagnostics |
| `music_query` | Reads objects (`track`, `pattern`, `note`, `clip`, `recording`) and their fields |
| `music_commands` | The commands, each with its parameters |
| `music_run` | Runs command steps `{command, params, as?}` in order, all or none; an undo takes back one step, not the run |
| `music_create` | Makes a new, empty song |
| `music_export` | Writes the song as it sounds (`.wav`), or its notes as a MIDI file (`.mid`) |
| `music_draft_ready`, `music_draft_reopen` | Asks the person to review your draft, or takes it back |

Every tool takes `path`, the song's path in the workspace. With `draft: true` your edits go to your
draft of the song; only the person merges or discards a draft.

## Values

- **pitch** is a MIDI note number: 60 is middle C, 12 more is an octave higher. On a drum track 36 is
  the kick, 38 the snare, 42 the closed hat, 46 the open hat; `preset.list {"kind": "drums"}` names every
  drum, and `preset.list` the lowest and highest pitch of the other instruments.
- **velocity** is how hard a note is played, above 0 to 1; 0.8 when left out.
- **volume**, **level** and **gain** are in decibels: 0 changes nothing, −6 is about half as loud.
  **pan** goes from −1, left, to 1, right.
- **Colors** are `{rgb: "#RRGGBB"}`.
- A **recording** is an audio file in the song, at most 30 minutes long and 450 MB large. It sounds at its
  own speed: the tempo says when it starts, not how fast it goes, and `song.fit` does not stretch it.
- A **clip** longer than its pattern loops it. Copies in a row of a clip that ends with its pattern sound the
  same as that, and so does a long clip that is split.
- A **section** is a name for whole bars. `fit: "repeat"` lets `song.fit` repeat or drop its
  `phrase`; an intro and an ending stay `fixed`.

## Commands by task

| Task | Command |
|---|---|
| Speed, time signature, key, swing | `song.setTempo {tempos}`, `song.setMeter {meters}`, `song.set {tonic, scale, swing}` |
| Make the song last as long as a film | `song.fit {duration, tempoChange?}`: seconds |
| Name parts of the song | `section.add`, `section.set`, `section.move`, `section.rename` |
| Add a track | `track.add {name, instrument: {kind, params?}}`; `kind: "audio"` for recordings, `kind: "submix"` for a submix |
| Volume, pan, mute, solo, where it plays into | `track.set` |
| Which sounds there are | `preset.list`: instruments with their presets, and effects; `preset.list {kind}`: one with its parameters and drums |
| Choose a sound | `instrument: {kind, preset?, params?}` of `track.add`, or `instrument.change {id, kind, preset?}` |
| Shape a sound | `instrument.set {id, params}`, `effect.apply {id, effect: {kind, params?}}`, `effect.set` |
| One reverb for several tracks | a submix with a reverb, and `send.add {track, submix, level}` for each |
| A value that changes over the song | `automation.set {id, param, keys}`: all its keys, as `music_inspect` reads them. `id` is what has the value: the track for `volume` and `pan`, its instrument for a parameter of the sound (`cutoff`), an effect for its `mix` and parameters, a send for its `level` |
| How it sounds, in numbers | `song.measure {start?, duration?, ids?}`: seconds; `ids` tells only of these tracks and sections |
| Write notes | `pattern.add {name, duration, notes}`, `note.add`, `note.set`, `note.move`, `note.quantize` |
| Notes less exact, as hands play them | `note.humanize {pattern, seed}`: another `seed` varies them another way |
| Read notes | `pattern.get {id, start?, duration?}`, a page at a time |
| Place music in the song | `clip.add {track, pattern, start, duration, sourceIn?}`, `clip.set`, `clip.move`, `clip.split` |
| Vary one place only | `clip.makeUnique {id}`, then change its new pattern |
| Bring in an audio file | `recording.add {name, path}`; the same file again answers the recording there is |
| Play it as it is | `clip.add {track, recording, start}` on a track of `kind: "audio"` |
| Play it at the pitch of notes | `track.add {name, instrument: {kind: "sampler", recording, params?: {root}}}`: `root` is the pitch it was recorded at |
| Delete | `edit.delete {ids}`: anything with an id |
| Copy | `edit.duplicate {ids}`: clips, notes, tracks, effects, patterns, or one section with all that plays in it |
| An audio file for a film | `music_export {path, to: "Song.wav"}`; `"options": {"stems": true}` writes a file for each track or submix that plays into the master |
| MIDI files | `file.import {path}`; `music_export` with a `.mid` path, which holds notes only: its `warnings` name the tracks whose recordings are not in it |

An instrument has an id of its own, `instrument:…`, which only `automation.set` takes. `music_inspect` lists
it, and `track.add` answers it as `instrument` for the next run. In the run that adds the track, choose the
sound with `instrument.change {id: "$pad", kind, preset?}`: the `as` of that step names the instrument.

## An instrument, a recording or a sampler

- **An instrument** plays the notes you write. Take it first: notes, tempo and key can all still change.
  Those with `"recorded": true` in `preset.list` play a real one: `piano`, `electricBass`, `acousticDrums`,
  `strings`, `flute`, `fiddle`, `zither` and `guitar`. Take them for a song that is to sound played by
  people, and the others, which compute their sound, for electronic music or beside them.
- **A recording on a track of kind `audio`** is what somebody sang, played or made elsewhere, heard as it
  is. Set the song's tempo to it before you write anything around it.
- **A sampler** plays one recording at the pitch of each note: a drum hit, a single note, a word. Twice as
  high is twice as fast, so stay within about an octave of its `root`.

You cannot hear what is in an audio file. `song.measure` answers its loudness and balance once it is in the
song; ask the person for its tempo, its key and the pitch it was recorded at.

## Parts that sound played

- **A flute and a fiddle play one note at a time, in breaths.** Notes that touch are one phrase: write each to
  the start of the next. Leave an eighth or more before the next phrase, where a singer would breathe.
- **Velocity is the expression.** Let it rise to the middle of a phrase and fall to its end, between about 0.5
  and 0.9. Soft and hard notes of a piano, a bass, drums and a zither are different recordings.
- **Bows and pads are heard late.** `preset.list` of one `kind` tells `heardAfter` of a preset whose notes need
  time to sound, in seconds. When the first note of a phrase has to land on a beat of a drum or on a cut of a film,
  start it about that much earlier: `heardAfter` × tempo ÷ 60 quarter notes. It is measured at a middle pitch and
  velocity, so take it as a start and listen; the notes that follow in the phrase stay on their beats.
- **Soft drum hits are ghost notes.** Below a velocity of about 0.35 a snare or a hat is dark and quiet: put
  such hits between the beats, and keep 0.7 and more for the beats themselves.
- **Hands are not a grid.** Write chords and a beat, then `note.humanize` each pattern with a `seed` of its own.
- **Spread a chord as two hands do:** its root below pitch 55 on the piano, the rest close together around 60 to
  76, and move each note to the nearest one of the next chord. Leave the bass alone below 45.
- **A drum kit is played by one person:** ghost notes of the snare at 0.2 to 0.35, the hat softer between the
  beats, a fill only where a section ends.

## A song that holds together

- **Start patterns of one chord sequence together.** A pattern of four bars that enters two bars late
  plays its first chord over the others' third. Let it enter with them, or in its middle:
  `clip.add {…, "start": 8, "sourceIn": 8}`.
- **Set levels by numbers.** Presets are not equally loud. Write everything, run `song.measure`, and add
  to each track's `volume` what its own `loudness` is short of. A place to start from, in LUFS: drums and
  what leads −20 to −22, bass −23, chords −21, pads and small parts −25 to −28, a reverb's submix −29.
- **A shared reverb gives back only the room:** `"params": {"mix": 100}` on the submix; the tracks
  themselves stay dry.
- **The master comes last.** Its id is in `music_inspect` (`kind: "master"`). A `compressor`, then a
  `limiter` with `ceiling` −1; raise the limiter's `inputGain` until the song is about −16 to −14 LUFS.
- **Let it grow.** Bring tracks in section by section, and move a track's `volume` or its instrument's
  `cutoff` with `automation.set`: sections of one loudness sound like a loop.

## Checks

`music_check` lists what is wrong with the song. Each diagnostic has a stable `code`, a `severity`,
a `message`, a `target` and, for some, a `fix`: a command step to run as it is. Act on the code, not
on the message, and run a `fix` only when it is what the person asked for. A diagnostic's `target`
is also a view: `music_inspect {"preview": true, "target": …}` draws it. The check renders the song and
measures it, so it finds what is technically wrong. A song without diagnostics can still be dull: tell
the person what to listen for, and do not say that it sounds good.

- `music.missing-pattern`, `music.missing-route`, `music.unknown-effect`: something names what is
  not there. The `fix` removes it, or give it another.
- `music.missing-recording`: the audio file of a recording is not there, or is not the one it names. While
  it is heard the song is not measured or exported as sound, and the message says whether it is: add the same
  file again with `recording.add`, or mute what plays it. An editor whose host keeps audio files does not
  put them into the song's file, so a song made there may lack them here. Or a clip or a sampler plays a
  recording that was deleted: it is silent, also in an export. In both cases `clip.set` or
  `instrument.set` gives it another recording.
- `music.unknown-instrument`: `instrument.change` to a kind `preset.list` names.
- `music.silent-song`, `music.silent-track`: nothing is heard. Add a clip, unmute the track, its
  submix or the master, or raise the volume with `track.set`.
- `music.unplayable-song`: a clip repeats a pattern of next to no length, or the song goes on for
  hours. Give the pattern its length with `pattern.set`, or shorten the clip. Or a track holds more than
  4,096 notes at once: shorten them. Or the effects, delays most of all, take more memory than there is:
  put one delay on a submix and send the tracks to it.
- `music.clipping`, `music.peak-near-limit`: the song peaks above, or just below, the most a file
  holds. The `fix` turns the master down; with an automated `volume` there is none, so lower its keys.
- `music.loudness-high`, `music.loudness-low`: above −9 or below −30 LUFS; music for a film is about
  −16, and under speech less. Change the tracks' `volume`, or run the `fix`.
- `music.voices-stolen`: more notes ring at once than the instrument plays. Shorten notes, take a
  shorter `release`, or give some of them to another track.
- `music.tail-cut`: a delay or a reverb rings on for more than 30 seconds, or a sampler plays a recording
  that long. Lower the feedback or the decay, set the sampler's `oneShot` to 0, or play the recording on a
  track of kind `audio`, so that the song lasts as long as it does.
- `music.note-out-of-range`: a drum there is not, or a pitch the instrument is not made for.
  `preset.list` gives both.
- `music.measure-pending`: the song is too long to render in a check. Run `song.measure`, then check
  again.
- `music.note-outside-pattern`: notes start after the pattern's end. Give the pattern a longer
  `duration`, or move the notes.
- `music.note-overlap`: a note starts while the same pitch still sounds. Shorten the first.
- `music.note-off-grid`: starts are a hair beside the grid; write a triplet with four decimals, or
  `note.quantize`.
- `music.note-out-of-key`, `music.unused-pattern`, `music.empty-pattern`, `music.section-gap`: often
  meant; look before you change them.

## Examples

Sounds from presets, and a mix corrected by what `song.measure` answers: `loudness` in LUFS, `truePeak`
in dB, and for each track its `energyShare` of the song. Here the first answer gives the bass 0.87 of it
and the pluck next to nothing, so one goes down and the other up.

```json
music_create {"path": "Evening.kmusic"}
music_run {"path": "Evening.kmusic", "steps": [
  {"command": "song.set", "params": {"tonic": "a", "scale": "minor"}},
  {"command": "track.add", "params": {"name": "Pad", "instrument": {"kind": "subtractive", "preset": "warmPad"}}, "as": "pad"},
  {"command": "track.add", "params": {"name": "Bass", "instrument": {"kind": "bass", "preset": "deepSub"}}, "as": "bass"},
  {"command": "track.add", "params": {"name": "Pluck", "instrument": {"kind": "subtractive", "preset": "pluck"}}, "as": "pluck"},
  {"command": "pattern.add", "params": {"name": "Chords", "duration": 16, "notes": [
    {"start": 0, "duration": 7.5, "pitch": 57}, {"start": 0, "duration": 7.5, "pitch": 60}, {"start": 0, "duration": 7.5, "pitch": 64},
    {"start": 8, "duration": 7.5, "pitch": 53}, {"start": 8, "duration": 7.5, "pitch": 57}, {"start": 8, "duration": 7.5, "pitch": 60}]}, "as": "chords"},
  {"command": "pattern.add", "params": {"name": "Low", "duration": 16, "notes": [
    {"start": 0, "duration": 7, "pitch": 33}, {"start": 8, "duration": 7, "pitch": 29}]}, "as": "low"},
  {"command": "pattern.add", "params": {"name": "Drops", "duration": 4, "notes": [
    {"start": 0.5, "duration": 0.5, "pitch": 69}, {"start": 1.5, "duration": 0.5, "pitch": 72}, {"start": 3, "duration": 0.5, "pitch": 76, "velocity": 0.6}]}, "as": "drops"},
  {"command": "clip.add", "params": {"track": "$pad", "pattern": "$chords", "start": 0, "duration": 32}},
  {"command": "clip.add", "params": {"track": "$bass", "pattern": "$low", "start": 0, "duration": 32}},
  {"command": "clip.add", "params": {"track": "$pluck", "pattern": "$drops", "start": 0, "duration": 32}},
  {"command": "song.measure", "params": {}},
  {"command": "track.set", "params": {"id": "$bass", "volume": -6}},
  {"command": "track.set", "params": {"id": "$pluck", "volume": 9}},
  {"command": "song.measure", "params": {}}
]}
music_check {"path": "Evening.kmusic"}
music_export {"path": "Evening.kmusic", "to": "Evening.wav", "options": {"stems": true}}
```

A song made as long as a film: the verse repeats its phrase, and the tempo gives the rest.

```json
music_create {"path": "Trailer.kmusic"}
music_run {"path": "Trailer.kmusic", "steps": [
  {"command": "section.add", "params": {"name": "Build", "start": 0, "duration": 32, "fit": "repeat", "phrase": 16}},
  {"command": "track.add", "params": {"name": "Pulse", "instrument": {"kind": "bass"}}, "as": "pulse"},
  {"command": "pattern.add", "params": {"name": "Eighths", "duration": 4, "notes": [
    {"start": 0, "duration": 0.4, "pitch": 40}, {"start": 0.5, "duration": 0.4, "pitch": 40}, {"start": 1, "duration": 0.4, "pitch": 40}, {"start": 1.5, "duration": 0.4, "pitch": 43}]}, "as": "eighths"},
  {"command": "clip.add", "params": {"track": "$pulse", "pattern": "$eighths", "start": 0, "duration": 32}},
  {"command": "song.fit", "params": {"duration": 24.4}}
]}
music_check {"path": "Trailer.kmusic"}
```

A shared reverb, a track whose volume rises over two bars, and its instrument, whose `cutoff` opens over eight:

```json
music_create {"path": "Space.kmusic"}
music_run {"path": "Space.kmusic", "steps": [
  {"command": "track.add", "params": {"name": "Lead", "instrument": {"kind": "subtractive"}}, "as": "lead"},
  {"command": "instrument.change", "params": {"id": "$lead", "kind": "subtractive", "preset": "hollowReed"}, "as": "sound"},
  {"command": "track.add", "params": {"name": "Room", "kind": "submix"}, "as": "room"},
  {"command": "effect.apply", "params": {"id": "$room", "effect": {"kind": "reverb", "params": {"mix": 100}}}},
  {"command": "send.add", "params": {"track": "$lead", "submix": "$room", "level": -9}},
  {"command": "automation.set", "params": {"id": "$lead", "param": "volume", "keys": [{"time": 0, "value": -20}, {"time": 8, "value": 0}]}},
  {"command": "automation.set", "params": {"id": "$sound", "param": "cutoff", "keys": [{"time": 0, "value": 600}, {"time": 32, "value": 4000}]}},
  {"command": "pattern.add", "params": {"name": "Call", "duration": 4, "notes": [{"start": 0, "duration": 1.5, "pitch": 72}, {"start": 2, "duration": 1.5, "pitch": 76}]}, "as": "call"},
  {"command": "clip.add", "params": {"track": "$lead", "pattern": "$call", "start": 0, "duration": 32}}
]}
music_check {"path": "Space.kmusic"}
```
