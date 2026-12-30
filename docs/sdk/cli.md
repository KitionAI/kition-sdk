---
layer: guide
summary: The kition command line: installing it, its commands, local media, agents, the gateway, the kit store, kit index and registries, environment, troubleshooting.
read-when: You install kition, install or upgrade kits in its store, run kition mcp, serve or gateway, or debug a kit that will not install or start.
deeper: agent.md, hosts.md, gateway-page.md
---

# The `kition` command line: kits on demand

`kition` is one small program with no kit inside. Kits are listed in a kit index, downloaded into
a kit store under `~/.kition` when you ask for them (or when your agent first opens a file of
theirs), and upgraded in place. Run `kition mcp` for an MCP client or `kition gateway` for a
workspace with editors and agents. Both can install kits on first use. For a program that uses
the Kits Service, install its kits with `kition kit install` before starting `kition serve`.

It is free on any machine, servers included, and needs no licence key.

If you know Docker, `kition` plays the same roles for kits:

| Docker | `kition` |
| --- | --- |
| an image | a kit: its engine executable, its `kit.json` and its editor package |
| a registry | the [kit index](#the-kit-index), whose packages come from [the npm registries](#the-registries) |
| `docker pull` | `kition kit install <kit>` (or nothing: `kition mcp` and the gateway install a kit the first time a file of it is opened) |
| the local image store | [the kit store](#the-store), `~/.kition/kits` |
| `docker run` | `kition mcp`, `kition serve`, `kition gateway`: the kits in use, running for one workspace |
| a mounted volume | the workspace folder (`--workspace`), the only folder the kits read and write |
| the daemon | [`kition gateway`](#the-gateway): the one process that holds one workspace's kits and editors |

The likeness ends there: Kition Desktop has the kits' editors inside it, and only the programs it
downloads are in this store ([below](#the-store)); a kit runs as a process of your system, not in a container (`--sandbox`
puts it in the operating system's sandbox), and a gateway serves one workspace, not the whole
machine.

## Installing it

Nothing has to be compiled, and Rust is not needed. Pick one:

```sh
# with Node.js 20 or later: npm installs kition for this platform and the `kition` command
npm install -g @kition/cli
kition --version
# or run it without installing; npx keeps it in npm's cache
npx -y @kition/cli kit install note
npx -y @kition/cli mcp --workspace <folder>
```

```sh
# without Node.js, macOS and Linux (glibc): the latest kition from npm, into ~/.kition/bin/kition
curl -fsSL https://unpkg.com/@kition/cli/dist/install.sh | sh
# To pin the installer and the command line to the same release, choose one source.
v=0.2.2026123007
curl -fsSL "https://unpkg.com/@kition/cli@$v/dist/install.sh" | sh -s -- "$v"
# Or extract the installer from that release's npm tarball on a mirror.
curl -fsSL "https://registry.npmmirror.com/@kition/cli/-/cli-$v.tgz" | tar -xzO package/dist/install.sh | sh -s -- "$v"
```

```powershell
# without Node.js, Windows (x64; Windows 11 on Arm runs it by emulation): into %USERPROFILE%\.kition\bin\kition.exe
irm https://unpkg.com/@kition/cli/dist/install.ps1 | iex
```

The npm package `@kition/cli` (`packages/kition` in kition-sdk) is a small Node launcher: its
`kition` command starts the `kition` of the optional package `@kition/cli-<platform>`, which npm
installs beside it on `darwin-arm64`, `darwin-x64`, `linux-arm64` and `linux-x64` (glibc) and
`win32-x64`, with the same arguments, standard input, output and error, and exits as it does. It
is the same `kition` the installers install. Installed with `--omit=optional` (or
`--no-optional`), on another platform, or on Linux with musl (Alpine), there is no `kition` for
it, and the command says so on standard error and names `install.sh`. `npm install -g @kition/cli`
again upgrades it; the kits in the store stay.

The scripts (`install/` in kition-sdk, published in `@kition/cli` as `dist/install.sh` and
`dist/install.ps1`) need neither Node.js nor npm, only `curl` (or `wget`) and `tar`. They go
through [the registries](#the-registries) in order: from the first that serves it, they read the
metadata of `@kition/cli-<platform>` for this machine (its `latest`, or the version given),
download its tarball, check it against the integrity (SHA-512) the metadata gives, check that its
`bin/kition` runs, and move it into `$KITION_HOME/bin` (`~/.kition/bin`) with one rename. A
registry that does not answer within 5 seconds, lacks the version or serves other bytes passes
to the next; when none serves it, nothing is installed and the message names every registry tried
and why. They never ask for administrator rights and never change a shell profile or the `PATH`:
they print the line to add. `install.sh` refuses Linux with the musl C library (Alpine) and says
so; `kition` is built for glibc 2.17 or later. Both read `KITION_HOME`, `KITION_VERSION` (as the
argument) and `KITION_NPM_REGISTRY`. By hand:

```sh
v=0.2.2026123007 p=darwin-arm64 r=https://registry.npmjs.org/      # or https://registry.npmmirror.com/
curl -fsSL "$r@kition%2fcli-$p/$v" | grep -o '"integrity":"[^"]*"'
curl -fsSLO "$r@kition/cli-$p/-/cli-$p-$v.tgz"
printf 'sha512-%s\n' "$(openssl dgst -sha512 -binary "cli-$p-$v.tgz" | openssl base64 -A)"   # the same
mkdir -p ~/.kition/bin && tar -xzf "cli-$p-$v.tgz" -O package/bin/kition > ~/.kition/bin/kition && chmod 755 ~/.kition/bin/kition
```

Running `install.sh` again replaces `kition` with the latest; the kits in the store stay.
`kition --version` names the SDK version it came with. `kition` has no update command of its
own: run the installer again, or `npm install -g @kition/cli`.

## Commands

```sh
# kits
kition kit list [--json]                  # the kits in the index and those installed
kition kit install <kit>[@<version>]...   # install kits; --all: every kit the index has for here
kition kit upgrade [<kit>]                # move a kit (and unpin it), or every kit not pinned, to the newest version for here
kition kit remove <kit>...                # remove every version of kits
kition kit info <kit> [--json]            # a kit's versions, files, folder, protocol and tools
kition kit add <path>                     # put a kit built or copied here into the store
kition kit pack <kit> [--out <folder>]    # write the kit in use as an archive for kit add
kition kit export <kit>... --out <folder> # write kits' editors for a web server of your own
# the fonts and other files the kits bring
kition resources list [--json]            # those the installed kits may use, and which are here
kition resources fetch <kit>...           # get all of a kit's now; --all: of every installed kit
kition resources clean                    # remove those no installed kit lists
# agents
kition agent add <claude|codex|cursor> [--workspace <folder>] [--scope user|project]
kition agent remove <agent> [--workspace <folder>] [--scope user|project]
kition agent list [--workspace <folder>]
# templates
kition template new <kit> <template> <file>   # a new document from a template, made by the kit
# media
kition media <operation> FILE             # inspect, encode or assemble local media
# servers
kition mcp [--workspace <folder>] [options]   # the kits' MCP server on stdio
kition serve --workspace <folder> [...]       # the Kits Service API on stdio (hosts.md)
kition gateway --workspace <folder> [...]     # one workspace's kits on loopback HTTP (below)
# troubleshooting
kition doctor [--json]
kition --version
kition --help
```

`kition <command> --help` and `kition kit <command> --help` print that command's own usage. A
mistyped command names the closest one and where its usage is, and exits with status 2:

```text
$ kition install note
kition: unknown command install; did you mean `kition kit install`?
run `kition --help` for the commands
```

`kit list` shows each kit with the version in use and the newest version this `kition` can run:

```text
$ kition kit list
KIT    NAME   INSTALLED  EDITOR     LATEST  FILES
note   Note   0.2.0      installed  0.2.0   .md .markdown
table  Table  -          -          0.2.0   .ktable
html   HTML   -          -          0.2.0   .html .htm
```

It lists the kits of [this store](#the-store), and those of a Kition Desktop that keeps its kits'
programs there too: `available` or `downloaded` under `INSTALLED`, at the version the app uses, and `in
Kition Desktop` under `EDITOR`, for the app has the editors inside it. A `-` under
`INSTALLED` is a kit the store does not hold yet, and `unavailable` one of which no version runs on
this machine with this `kition`; with none installed, `kit list` says so on stderr.

`(upgrade)` after a version means a newer one is in the index; `(pinned)` means the version was
asked for by number; `(newer than the index)` means the index offers only older versions (see
[the kit index](#the-kit-index)). When the index cannot be read, `kit list` says so on stderr and still lists
the installed kits. `--json` prints the same as JSON: `home`, `platform`, `index`
(`location`, `read`, `stale` or `error`), `host` and `kits`, each with `name`, `id`, `displayName`,
`extensions`, `state`, `wanted`, `installed` (every version present), `inUse`, `pinned`, `latest`,
`upgrade`, `inIndex` and the `executable` in use. `state` is `downloaded` (a version of it is in use),
`available` (an install brings one) or `unavailable` (no version of it runs here). `host` is the `name` and
`version` of a desktop app that keeps its kits in this home, or `null`, and `wanted` the version of the
kit that app uses, or `null`. With `--index` the app is left out: that index alone says what there is.
An address in `location` is shown without the password and the query it may have.

`kit install <kit>` installs the newest version this `kition` can run and uses it from then on.
`kit install <kit>@<version>` installs that version and pins it: it stays in use when newer ones
are installed, and `kit upgrade` without a kit leaves it alone, until `kit install <kit>` without a
version. `kit install` takes several kits
(`kition kit install note table html`), and `kit install --all` installs every kit the index has a
build of for this machine, naming on stderr the ones it skips and why. A kit that fails does not
stop the others; the exit status is 1 when any failed. While a kit downloads, stderr shows its
name, the bytes done and the total, and the percent, on one line written over as it goes; only
when stderr is a terminal, so scripts and `kition mcp` see nothing of it. `--progress json` (on
`kit install` and `kit upgrade`) writes each update as one JSON line on stderr instead, terminal
or not, for a host that shows the download itself:
`{"kition":"progress","name":"note","done":4200000,"total":11000000}` (`name` is the kit, or
`<kit> editor` for its editor package; the last line of a download has `done` equal to `total`). `kit upgrade <kit>`
unpins the kit, installs its newest version, and removes the older ones; when the newer program or
its editor does not come, or the index lists no editor for it and the kit has one here, the version
in use stays as it is, with both. `kit remove` takes several kits, as `install` does. It removes all
versions, the editors and the version pin of each kit. `<kit>` is the short name (`note`) or the kit id (`kit.note`).

`kit info <kit>` states what one kit is here and in the index:

```text
$ kition kit info note
note (kit.note): Note
files:       .md .markdown
installed:   0.2.0 (in use)
in index:    0.2.0
newest here: 0.2.0
folder:      /Users/me/.kition/kits/note/0.2.0
executable:  /Users/me/.kition/kits/note/0.2.0/kition-note
protocol:    kition-kit/1
agent:       prefix note
tools:       note_inspect note_commands note_run note_query note_batch ...
```

The tools are those the installed `kit.json` declares (its `agent` prefix, and `agent.drafts`,
`agent.objectModel`, `agent.export`, `creates` for the tools that depend on them). `--json` prints
`name`, `id`, `displayName`, `extensions`, `installed`, `inUse`, `pinned`, `available` (each
index version with its `protocol`, `platforms` and `runsHere`), `latest`, `folder`, `executable`,
`protocol`, `agent` (`prefix`, `tools`) and `platform`.

### Kits that are not in the index, and machines without a network

`kit add <path>` puts a kit built here, or copied from elsewhere, into the store. It checks the kit
as an install from the index does (its `kit.json` is `kit.<name>` at a semver version, speaks this
`kition`'s Kit Process Protocol, and names an executable that is there) and moves it into
`kits/<kit>/<version>/` with the same one rename. A kit of another protocol is refused with the
message an install gives. `<path>` is one of:

- a kit archive: a `.tar.gz` with `kit.json` and the executable at its top (what `kit pack`
  writes);
- a folder holding `kit.json` and the executable it names (`headless.executable`);
- a kit executable, whose `kit.json` is the nearest one above it naming it, as `--kit` finds it
  (`kition kit add ../kition-board/target/release/kition-board`).

A version installed already is left as it is: remove the kit first to replace it.

`kit pack <kit> [--out <folder>]` writes the version of the kit in use as
`kition-<kit>-<version>-<platform>.tar.gz` (default: in the current folder). Copied to another
machine of the same platform, `kition kit add <that file>` installs it there, with no network.

### Kits for a web server of your own

`kit export <kit>[@<version>]... --out <folder>` writes kits' editors as a page shows them with
[`KitionEmbed`](embed.md), the [viewer](viewer.md) or the [embed server](url.md), and as
[`openKitPackage`](script.md) reads them in Node:

```text
$ npx -y @kition/cli kit export note --out kition
wrote kition/note-ui (note 0.2.2026122601)

kition/
  note-ui/          the kit's editor and its engine, what the npm package @kition/note holds
  resources/        the fonts and other files the kits bring, once for all of them
    fonts/          each named by its content, <sha256>.ttf
```

Upload the folder as it is to the kits' own origin, `resources/` beside `note-ui/`, and give the
embed the address of `note-ui/`; which policy to serve it with is in
[the embed reference](../platform/reference/embed.md#3-hosting-kit-packages). Several kits may go
into one folder, in one command or in several; they share its `resources/`, which is not written
for a kit that brings no such files (its package has no `resources.lock.json`). Without a version
(`note@<version>`) it writes the one the gateway would open here: a development build, else the
version in use, else the newest editor installed. With none here it writes the newest in the index
that this `kition` can run and that has an editor. It downloads what is not in
[the store](#the-store) into it. A `<kit>-ui/` that is there already is left alone, and that kit
fails: remove it first, or export to a new folder. The exit status is 1 when any kit failed.

## Local media

Twelve operations run directly in the CLI. They use the SDK media crates
and work without an installed editor or external media executables. The other media
operations use the installed Motion kit. See `kition media --help` for the full list.

```sh
kition media wave bus.f64 --params '{"sampleRate":48000,"channels":2,"bits":32}' --output bus.wav
kition media dsp mono.f64 --params '{"operation":"filter","kind":"bandpass","frequency":[80,350],"order":2,"sampleRate":48000,"channels":1}' --output - > band.f64
kition media dsp band.f64 --params '{"operation":"rms","frame":2048,"hop":512}' --output - > rms.f64
kition media mix score.json --params '{"sampleRate":48000,"channels":2,"peakDbtp":-1.5}' --output score.wav
kition media levels mastered.wav
kition media cut first.mp4 --params '{"sections":[[60,24],[12,12]],"quality":15}' --output edit.mp4
kition media sheet edit.mp4 --params '{"frames":[0,12,24],"size":[320,180],"cols":3,"rows":1}' --output frames.jpg
kition media black cut.mp4 --params '{"seconds":0.1,"threshold":0.06}'
kition media master mix.f32 --params '{"sampleRate":48000,"channels":2,"targetLufs":-14,"peakDbtp":-1.5}' --output mastered.wav
kition media assemble first.mp4 --params '{"files":["last.mp4"],"audio":"mix.wav","audioBitrate":256000}' --output cut.mp4
kition media assemble cut.mp4 --params '{"audioFrom":"cut.mp4","size":[1280,720],"quality":18}' --output preview.mp4
kition media encode-frames frames.rgba --params '{"size":[1920,1080],"frames":90,"fps":30,"pixelFormat":"rgba"}' --output render.mp4
kition media samples cut.mp4 --params '{"hashes":true}'
kition media samples cut.mp4 --params '{"format":"png","startFrame":24,"count":1}' --output cover.png
kition media samples cut.mp4 --params '{"format":"f32le"}' --output mix.f32
kition media samples sound.mp3 --params '{"format":"f32le","sampleRate":48000,"channels":2}' --output sound.f32
```

- `wave` stores interleaved little-endian float64 samples from a file or stdin.
  Supply `sampleRate` (8000–192000), `channels` (1 or 2) and `bits`. Choose
  16 or 24 for signed PCM, or 32 for floating-point WAV with headroom above
  full scale. The samples bypass normalization, compression and limiting.
- `dsp` reads the same input format. Set `operation` to a signal operation
  from the table below. Use `--output -` for binary float64 results. Each
  invocation processes one buffer of up to 67,108,864 input samples.
- `master` reads interleaved finite float32 little-endian PCM from a file or stdin
  (up to 256 MiB). Supply `sampleRate` (8000–192000) and `channels` (1 or 2).
  The WAV output uses 24 bits by default, or set `bits` to 16. Optional `tempo`
  (0.5–2) changes duration while preserving pitch. Optional `targetLufs` sets a
  constant gain from integrated loudness before linked peak limiting. `limit` is
  a linear amplitude ceiling. `attackMs` and `releaseMs` default to 5 and 80.
  `peakDbtp` caps measured true peak by reducing gain if necessary. The report
  measures the final quantized samples, including any gain reduction.
  For speech, `highpass` sets a cutoff in Hz, `eq` takes [frequency in Hz, bandwidth
  in octaves, gain in dB], and `compressor: true` applies linked compression.
  Processing follows tempo adjustment and precedes normalization and peak limiting.
- `mix` takes the same mastering parameters and a JSON plan of up to 16 MiB from a file
  or stdin (`-`). For example, `{"duration":3,"cues":[{"file":"voice.wav","at":0.5,"fadeOut":0.2}]}`
  places a recording half a second into a three-second WAV. Paths resolve from the
  working directory. Sources can be standalone recordings or AAC-LC tracks in MP4.
  The output clock uses `sampleRate` and `channels`. An explicit empty cue list yields
  silence. The unmastered bus and each decoded source have a 256 MiB float32 limit.
  Cue times are in seconds. Use `at` on the timeline, `offset` in the source,
  `duration` for the maximum playback length, and `rate` (1/32–32) for a speed
  change that also changes pitch. Optional `dips` subtract Gaussian pulses
  [center, width, depth] from the linear `gain` (default 1). An `envelope` of
  increasing [time, multiplier] pairs interpolates linearly in cue time.
  `fadeIn` and `fadeOut` apply linear ramps over the requested output interval.
- `levels` measures a recording or an MP4 AAC track. It returns the sample frame count,
  integrated LUFS and true peak in dBTP. Silence has null levels.
- `cut` re-encodes a picture-only AVC movie at its source frame rate. Each entry in
  `sections` is a zero-based [start frame, frame count] pair. Ranges play in list
  order and may repeat. Omit the list for the entire track. Optional `size` gives the
  output dimensions. `intro` and `outro` each accept a PNG or JPEG `file` and a positive
  number of `frames`. Each card and the edited track accept `fadeIn` and `fadeOut` in
  frames. Use `assemble` to attach the final soundtrack.
- `sheet` lays out video `frames` in list order across `cols` columns and `rows` rows.
  Set the tile `size` in pixels or keep the movie dimensions. A single tile makes a
  cover. For raw RGBA input, supply the `source` dimensions in place of frame numbers.
  Use `padding` between tiles and `margin` at the edges. The `background` takes three
  8-bit RGB values. Output is PNG or JPEG according to the file extension.
- `black` reports [start, end) intervals in seconds for constant-rate AVC video.
  Set the minimum `seconds`, maximum normalized luma `threshold` and optional
  dark pixel `fraction` (default 0.98). The last interval may end at the movie boundary.
- `assemble` uses the first file and then `files` in order. Supply complete, unrotated,
  constant-rate H.264 shots with matching codec configuration and display properties.
  It copies video packets, converts track clocks and replaces all source audio. Supply
  a mono or stereo WAV at 32, 44.1 or 48 kHz matching the total length to the nearest
  sample. To copy a complete matching AAC-LC track from an MP4, set `audioFrom`
  to its path in place of `audio`. The CLI preserves the encoded packets and
  priming. For video only, set `silent` to true. Optional `title` and `comment` set MP4
  metadata. Setting `size` re-encodes a limited-range BT.709 preview. The two dimensions
  must be even. Lower `quality` values in the range 0–51 request higher quality.
  Alternatively, `maxKbps` selects variable bitrate with a target of 75% of the maximum.
  Use `keyInterval` for the maximum GOP length and `level` for the AVC level number
  (41 for 4.1, raised if needed). `audioLanguage` and `captions.language` are three
  lowercase letters. `captions` accepts a single ordered UTF-8 timed text track,
  e.g. `{"language":"eng","cues":[{"startMs":0,"endMs":500,"text":"Hello"}]}`.
  Cues cannot overlap or extend beyond the video. `coverPng` embeds a PNG file
  up to 16 MiB as cover art. `samples` reads the cues and the cover SHA-256 digest.
- `encode-frames` reads exactly `frames` tightly packed `rgb24` or `rgba` pictures from a
  file or stdin (`-`). MP4 requires an integer frame rate of 1–240 and ignores alpha.
  Choose `rgba-over` for a reusable background. Prepend one background RGBA
  picture to the stream of `frames` foreground pictures. The encoder composites
  each pair in display space before converting the result to video planes.
  For MP4, `pixelFormat` may also be `image`. Prepend each PNG or JPEG with a
  four-byte big-endian byte count (up to 64 MiB). The encoder resizes each image
  to `size` as needed.
  For a PNG, set `frames` to 1, omit `fps` and `quality`, and optionally set `resize`
  to a width and height. PNG retains alpha.
- `composite - --output -` takes two equally sized straight RGBA8 layers
  on stdin, background first, and writes one straight RGBA8 layer. Both layers
  use the same dimensions and can contain up to 33,554,432 pixels each.
- `samples` reports MP4 timing. Add `audio: true` for AAC or `hashes: true` for
  SHA-256 hashes and presentation ticks in decode order. For decoded frames choose
  `gray8`, `rgb24`, `rgba` or single-frame `png`. Use zero-based `startFrame`, `count`,
  `crop` as [x, y, width, height] and `size` as [width, height]. For resized frames, choose a
  `filter` of `bilinear`, `bicubic` (Catmull–Rom) or `lanczos3`. The defaults are
  bilinear for gray and Lanczos3 for color. Output follows
  presentation order. `f32le` emits interleaved AAC-LC audio after priming and
  reports integrated loudness and true peak. Select `sampleRate` and `channels` to
  convert the output PCM. Packet timestamps keep their source timescale.
  For standalone WAV, MP3, FLAC or AIFF
  recordings, `f32le` accepts an output `sampleRate`, one or two `channels` and an
  optional maximum `count` of sample frames. PNG and JPEG accept `rgba` at original size.

Use a fresh output path. A failed conversion leaves no partial file. Reports go to stdout
as JSON. For `samples`, `dsp` and `composite`, `--output -` sends bytes to stdout and JSON to stderr.

### Signal operations

The table lists the required parameters in addition to `operation`. Pass a mono signal
unless `channels` is listed. Rates and frequencies are in Hz. Window lengths and hops
are sample counts. Choose a power of two from 64 to 8192 for `frame` and a `hop`
between one thirty-second of the frame and its full length.

| Operation | Parameters | Result |
| --- | --- | --- |
| `filter` | `sampleRate`, `channels`, `order` (1–12), `kind`, `frequency` | Butterworth filtered samples. Use one cutoff in an array for `lowpass` or `highpass`, two in ascending order for `bandpass` or `bandstop`. |
| `convolve` | `kernel` | Full linear convolution. Append the impulse response and specify its sample count. |
| `correlate` | `kernel`, `valid` | Append the reference. For full correlation subtract `kernel - 1` from the peak index to get the lag. Set `valid` to true for complete overlaps only. |
| `rate` | `sampleRate`, `targetRate`, `channels` | Band-limited conversion to a new rate, rounding fractional output length up. |
| `resample` | `frames`, `channels` | Fourier resampling of periodic material to an exact length, up to 4,194,304 frames on either side. |
| `window` | `width`, `maximum` | Running mean, or maximum when true, with reflected edges. |
| `peaks` | `distance`, `prominence` | Indices of local maxima. |
| `rms` | `frame`, `hop` | Centred RMS per window. |
| `activeRms` | `frame`, `hop`, `gateDb` | One RMS level in dBFS for windows above the gate relative to the loudest window. |
| `centroid` | `frame`, `hop`, `sampleRate` | Spectral centroid per window in Hz. |
| `pitch` | `frame`, `hop`, `sampleRate`, `low`, `high` | Pitch per window in Hz, with zero for unvoiced windows. The lowest period must fit in the frame. |
| `bounds` | `thresholdDb` | First active sample and exclusive end at an absolute level in dBFS. |
| `trim` | `frame`, `hop`, `topDb` | First active sample and exclusive end relative to the loudest window. |
| `shortenPauses` | `threshold`, `minimum`, `keep` | Shorten runs below the linear amplitude threshold when they reach the specified minimum length. |
| `beats` | `sampleRate` | Tempo in BPM followed by beat times in seconds, or a single zero if no steady beat is found. |
| `onsets` | `sampleRate` | Alternating time in seconds and normalized spectral flux. |

## Your agent

```sh
kition agent add claude           # Claude Code, for this folder
kition agent add codex            # Codex (its MCP servers are the user's)
kition agent add cursor           # Cursor: .cursor/mcp.json in this folder
kition agent list                 # where kition is registered
kition agent remove cursor
```

`agent add` registers this `kition` as the MCP server named `kition`, running `kition mcp`. It
prints exactly what it ran or wrote. Running it again renews the registration: the command that
starts `kition`, and the folder and the app when `--workspace` and `--app` name them; without them
those of the registration stay. The command it registers is the one that will still start this
`kition` later:

| How `kition` runs | `<kition>` in the registration |
| --- | --- |
| Installed by `install.sh` or `install.ps1`, or built | its absolute path, so the agent finds it even when `~/.kition/bin` is not on its PATH |
| `npm install -g @kition/cli` | npm's `kition` command, by its absolute path (`<prefix>/bin/kition`; `<prefix>\kition.cmd` on Windows, through `cmd /c`), not the executable inside `node_modules`: npm puts the command back at the same place on every upgrade |
| `npx -y @kition/cli agent add ...` | `npx -y @kition/cli` (`cmd /c npx -y @kition/cli` on Windows): npx runs `kition` from npm's cache, which npm may clear |
| A project's `npm install @kition/cli` | the project's `node_modules/.bin/kition` |

The npm package's launcher tells `kition` how it was started in the environment variable
`KITION_LAUNCHER`, a JSON object: `via` (`npx` or `npm`), `command` (the words that start this
`kition` again: `["npx", "-y", "@kition/cli"]`, or the absolute path of npm's `kition` command) and
`executable` (the `kition` it started). `kition` takes it only when `executable` is itself, so a
value another program inherited changes nothing. The launcher sets it only when it can tell; a
launcher installed another way (pnpm, yarn) leaves it out, and `kition` registers its own path.
`KITION_BINARY` names another `kition` executable for the launcher to start (a development
build).

| Agent | `--scope project` (default, except Codex) | `--scope user` |
| --- | --- | --- |
| Claude Code | `claude mcp add -s local kition -- <kition> mcp --workspace <folder>`, run in the folder | `claude mcp add -s user kition -- <kition> mcp` |
| Codex | refused: Codex keeps MCP servers for the user only | `codex mcp add kition -- <kition> mcp` (the default) |
| Cursor | `<folder>/.cursor/mcp.json` | `~/.cursor/mcp.json`, with `--workspace ${workspaceFolder}` |

The project folder is `--workspace`, else the current folder; it is also the folder the server
edits. A user registration edits the folder the agent works in, unless `--workspace` fixes one.
Claude Code's `local` scope is the one for a folder that is private to you; its `project` scope
writes a `.mcp.json` meant to be shared, which an absolute path to your `kition` does not suit.

What is registered already is read from the file each agent keeps: `~/.claude.json` and
`~/.codex/config.toml`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` put them, and Cursor's `mcp.json`. A
file that cannot be read is left alone, with an error.

- Claude Code and Codex write a registration whole, through their own commands, found on the PATH;
  when one is not there, `agent add` says so. A registration that you added to (a variable in `env`,
  a time limit, another option of `kition mcp`) would lose that, so it stays as it is, and `agent
  add` prints the command and arguments to set in it by hand. When Claude Code does not take the new
  one, the old one comes back; when `agent add` is stopped in between, run it again for the same folder
  and scope: it goes on with the app and folder that were there (until then they are kept in a file
  `.claude.json.kition-…` beside Claude Code's).
- In Cursor's file `agent add` changes the command and arguments of the server `kition` and nothing
  else: what you added to it stays, as do every other server and setting, the order of the keys and
  the file's permissions. It is written to a temporary file beside it and renamed into place; when the
  file is a link, the one it leads to is changed.
- A server named `kition` that starts anything but `kition mcp` is not one of `agent add`: it stays
  as it is, and the error says where it is.

`agent remove <agent>` removes the server named `kition`, with what you added to it. Without `--scope`
it looks in both: Claude Code's local scope for the folder and its user scope, Cursor's project file
and user file. A server that is not one of `agent add`, or that is another folder's, stays and is named.
`agent list` and `kition doctor` name what you added (`env TOKEN`) and never print its value.

By hand, the same registration is:

```sh
claude mcp add kition -- kition mcp --workspace "$PWD"
```

or, in an `mcpServers` file:

```json
{ "mcpServers": { "kition": { "command": "kition", "args": ["mcp", "--workspace", "/absolute/path/to/folder"] } } }
```

`kition mcp` without `--workspace` serves the folder it starts in, and names the workspace it
serves on stderr when it starts (`kition mcp: workspace /path (the current folder; --workspace
names another)`).

With no `--kit` and no `--kits-dir`, the server's kits are the store's: the version in use of each
installed kit. A kit the environment names (`KITION_KIT_<KIT>_BINARY`, a development build) is used
instead of the store's. `--kit <path>` and `--kits-dir <folder>` name the kits instead, and with
either, the store is not used. Every other option is in [agent.md](agent.md#the-server).

### Kits installed on first use

The server reads the kit index when it starts (the copy kept from the last hour, if there is one).
A kit the index lists and the store does not hold is installed the first time the agent names a
file of it:

- Each kit's own tools (`note_inspect`, `note_run`, ...) are there for the installed kits. Beside
  them, while some kit in the index is not installed, the server offers `kit_inspect`: called on a
  file of a kit that is not installed, it installs the kit, then inspects the file. The server then
  sends `notifications/tools/list_changed` (it declares `tools.listChanged`), and the kit's own
  tools appear in the next `tools/list`.
- With `--unified`, the `kit_<action>` tools cover the installed kits and the ones the index lists;
  any of them, called on a file of a kit not installed, installs it first.
- The server's instructions name the kits that would be installed.

When a kit cannot be installed, the call answers why and what to do, as a tool error
(`isError: true`, `structuredContent.error`):

| Case | `error.code` | `retryable` | The message says |
| --- | --- | --- | --- |
| No kit in the index opens the extension | `invalid-params` | no | which kits there are, and the file types they open |
| The index or the archive cannot be reached | `unavailable` | yes | what failed; try again later, or ask the person to run `kition kit install <kit>` |
| The kit speaks another Kit Process Protocol | `not-allowed` | no | the protocols, and to upgrade `kition` (or the kit) |
| `--no-install` | `not-allowed` | no | the person installs it with `kition kit install <kit>` and restarts the server |

`--no-install` turns automatic installs off; `--index <address or file>` reads another index.

Why the per-kit tools of a kit not installed are not listed before it is: they come from the
kit's `kit.json` (its commands, its object model, whether it keeps drafts), which comes with the
kit. A client that does not follow `tools/list_changed` sees the new tools when it starts the
server again; by then the kit is installed.

## The gateway

`kition gateway --workspace <folder>` serves one workspace's kits on `http://127.0.0.1:<port>`,
as the one process that holds them: an editor page that opens a workspace file in its kit's own
editor (`/page/?path=<file>`), the kits' editor packages (`/kits-ui/`), the Kit AI bridge to the
editors attached to it, the workspace's files for them, file grants, the agent's drafts for the
person to review (`/page/review?path=<file>`), and the kits' MCP server. A `kition mcp` started for
the same workspace relays to it ([agent.md](agent.md#editors-attached-to-a-gateway)), so an agent's
edit of a file open in the page happens in its editor, live. The page, its addresses, how a browser
gets in and how a host frames it behind a proxy: [gateway-page.md](gateway-page.md).

```sh
kition gateway --workspace <folder> [--port <n>] [--stdin-lifetime] [--idle-timeout <seconds>]
               [--open [<file>]] [--kit-ui <folder>]... [--unified] [--kit <path>] [...]
kition gateway url --workspace <folder> [<file>] [--review]
```

- `--port <n>`: the port; by default 0, a free one the system picks. It listens on 127.0.0.1 only.
- `--stdin-lifetime`: stop when stdin closes, so the process that started it takes it along.
- `--idle-timeout <seconds>`: stop after this long with no request and no editor attached.
- `--open [<file>]`: print on stderr an address that opens the page (for `<file>`) in a browser.
  It lets one tab in within two minutes, and that tab's session lasts twelve hours;
  `kition gateway url --workspace <folder> [<file>] [--review]` prints another one for the gateway
  already serving the folder (on stdout).
- `--kit-ui <folder>`: serve this development build of a kit's editor instead of the store's: an
  editor package folder (`index.html` and the kit's `kit.json`, as Kition's
  `scripts/build-kit-ui.sh` makes `public/kits/<kit>-ui/`), or a kit repository checkout with its
  editor built in `web/dist/` (`pnpm --dir web build`), whose `kit.json` is the repository's. It is
  served under its `kit.json`'s version with `Cache-Control: no-cache`. Repeat it for more kits.
- The kit options of `kition mcp` (`--unified`, `--drafts`, `--guard`, `--require-basis`, `--kit`,
  `--kits-dir`, `--sandbox`, `--no-system-fonts`, `--index`, `--no-install`, `--call-timeout-secs`,
  `--idle-timeout-secs`, `--memory-limit-mib`) choose its kits and its MCP server as they do there.

On start it prints one JSON line on stdout, then serves:

```text
$ kition gateway --workspace ~/notes
{"apiPrefix":"/api/v1","kition":"gateway-ready","lockfile":"/Users/me/.kition/run/f35a82c17e3c034a0f3ea7e8bf34423c.json","pid":32783,"port":51512,"protocol":"kition-gateway/1","url":"http://127.0.0.1:51512","version":"0.2.2","workspace":"/Users/me/notes"}
```

The token every request needs is not on stdout, which supervisors and terminals tend to keep: it
is in the lockfile, `KITION_HOME/run/<key>.json`, readable by this account only (`0600`, in a
`0700` folder), with the same fields as the ready line but `kition` and `lockfile`, and also
`format` (1), `token` (64 hex digits, new for each start), `unified` and `started` (Unix seconds).
`<key>` is the first 32 hex digits of the SHA-256 of the canonical workspace path. The gateway
removes its lockfile when it stops.

One gateway serves a workspace. A second one for the same folder (however it is spelled) finds
the first through its lockfile, prints `{"kition":"gateway-running", ...}` with the first one's
fields, says so on stderr, and exits with status 3. A lockfile whose gateway is gone (nothing
answers at its address with its token, process id and workspace) is replaced. The gateway stops
on SIGINT, SIGTERM or SIGHUP (and as above), finishes what it is answering, saves and stops its
kits, and removes its lockfile.

Every request but `GET /health` needs the token in the `Kition-Token` header (a signed URL stands
in for it on the reads that cannot carry a header); a request whose `Host` is not
`127.0.0.1`, `localhost` or `[::1]`, or that comes from another origin (`null` included), gets
`403` before anything else. The routes, under `/api/v1` unless shown otherwise:

| Route | What |
| --- | --- |
| `GET /health` (no token) | `{"code":200,"message":"success","data":"healthy"}` |
| `GET /gateway` | its `protocol`, `version`, `pid`, `workspace`, `unified` and `started` |
| `GET /kits` | the kits, the extensions each edits (`extensions`) and only views (`views`, opened read-only), and whether each is installed |
| `GET /kits/editors` | each kit's editor package: the version a page loads, whether it is installed (`base`, where from), whether the index offers it, its download |
| `GET /kits/fonts`, `POST /kits/fonts/match`, `GET /kits/fonts/<font>` | the fonts installed where the gateway runs, lent to its editor pages as they are to the kits it runs: the families, the faces for the families a document names, and one font file. Empty under `--no-system-fonts` |
| `POST /kits/editors/install` | `{kit}`: installs the kit's editor package (`202`); `GET /kits/editors` follows the download |
| `PUT /kits/files?path=[&document=][&expected=][&protects=true]` | an editor saves its document (only over the version `expected` names, else `409 file_conflict`; `protects`: the bytes open only with a password and the file may not, so no copy of it as it was is kept) or writes a new file; answers the new `version` |
| `GET`/`PUT /kits/kdm-state?path=&kit=` | the KDM state an editor keeps for its document and the comments part written with it in one commit (at the body's end, its length in `Kition-Comments-Length`; a write without it deletes the stored one, `400 invalid` for a part that does not check), in the workspace's document data (`.kition/data/<fileId>/state.bin` and `comments.json`); `204` when nothing is stored for this kit; `200` with the comments part alone (an empty snapshot) and `Kition-Kdm-State: none` when the stored state is another kit's or a part is stored alone, or `Kition-Kdm-State: unreadable` when the stored state does not read and its comments part does; `500 unreadable` when nothing reads; `409 read-only` while another Kition (Kition Desktop) holds the store's lock. A read answers the data's version, the store's commit generation (a decimal string, new on every commit of the state or the comments part by any writer), in `Kition-Data-Version`, absent when nothing is stored. A write names its snapshot's version in `Kition-Kdm-State-Version`, and the data version it read in `Kition-Expected-Data-Version` (`none` when nothing was stored; optional for other callers, always sent by the page); the store compares and writes in one critical section, and when that is not the stored version the write is refused, `409 conflict`, with the stored `version` in `data`, and writes nothing. A write answers `200` with `data.version`, the new generation (`null` when nothing is stored), and `warnings` when the store holds the write as committed and a step after the commit failed; a write that committed nothing is a failure, whose `data.version` is the generation still stored. On start the gateway deletes the stores this replaced, `.kition/replicas/` and `.kition/drafts/`, and says so on stderr |
| `POST /gateway/sign` | `{path}`: a signed URL under `/kits-ui/`, `/kit-files/` or `/resources/`, for a frame or worker that sends no header |
| `GET /gateway/page-session/<nonce>` | through a signed bootstrap only, once: a page session ([gateway-page.md](gateway-page.md)) |
| `/kits/grants/*` | file grants for an editor's kit (KitFiles); the person picks among `POST /kits/grants/choices` |
| `GET /kits/bridge`, `POST /kits/bridge?session=` | the Kit AI bridge to an attached editor |
| `GET /kits/drafts`, `GET /kits/drafts/compare`, `POST /kits/drafts/merge`, `POST /kits/drafts/discard` | the person's review of the agent's drafts. A listed draft and a comparison answer `stale`, `changed` (of `file`, `data`) and `versions: { file, data }`. A merge's body is `{ path, overwrite?, versions? }`: `409 stale` (`40905`, with `changed` and `versions` in `data`) when the file or its data changed since the fork, or since the `versions` an overwrite names; `409 unsaved` (`40915`) while the file's headless document holds unsaved edits or data not kept; success answers `sha256` and `versions: { file, data }`, the versions the merge left (a comparison of a kept draft with them holds only the merge's own changes), and may add `warnings` and `draftKept: true`; merging a kept draft again is a plain merge, refused as `stale`, then an overwrite naming the versions compared. `versions.data` is `null` when the file id's manifest does not read. A discard may answer `discarded: false` with `warnings` ([drafts](agent.md#drafts)) |
| `POST /mcp/kits` | the kits' MCP server (Streamable HTTP, one JSON answer per message); headers below |
| `GET /kit-files/<path>` (no prefix) | workspace files as kits read them (`ETag` is the version stamp): no hidden file, nothing a link leads to outside |
| `GET /kits-ui/<kit>@<version>/<file>` (no prefix) | an editor package's files, `immutable` (a development build `no-cache`), with an `ETag` and single ranges |
| `GET /resources/<kind>/<sha256>.<extension>` (no prefix) | a font or another file the kits share, by its content: from `~/.kition/resources/`, else from a development build's own `resources/`, else downloaded first, a file damaged there counting as one that is not there; `404` for one that is not here and no kit lists, `503` with the reason when it cannot be had now |
| `GET /page/`, `/page/review` (no prefix) | the editor page ([gateway-page.md](gateway-page.md)) |

`/api/v1/gateway` and `POST /api/v1/mcp/kits` need the token itself; the other routes take a page
session in `Kition-Token` too, and the reads under `/kit-files/`, `/kits-ui/`, `/page/` and the
bridge stream a signed URL.

`POST /api/v1/mcp/kits` also reads, each optional:

| Header | What |
| --- | --- |
| `Kition-Mcp-Connection` | the client's connection: 16 to 128 letters, digits, `-` or `_`, drawn at random once per connection and sent with every message (anything else is `400`). Its requests in flight and cancellations are its own, and it is its own agent, named from its `initialize`'s `clientInfo.name`. Without it, each message is a connection of its own |
| `Kition-Mcp-Options` | a JSON object: `draft` (`--drafts`), `guard` (`premise`, `epoch` or `off`, as `--guard`), `requireBasis` (`--require-basis`), and for the host only `origin` (`system`) and `originLabel` (1 to 64 letters, digits, `-`, `_` or `.`; `host` when absent). Any other key or value is `400`. What a message leaves out is as the gateway was started (`kition gateway --drafts`, `--guard`, `--require-basis`); a system write takes none of the gateway's |
| `Kition-Host-Token` | the host's own token, which `origin: "system"` needs (`403` without it) |

A host that starts the gateway for itself may set `KITION_GATEWAY_HOST_TOKEN` in its environment
(32 to 256 visible ASCII characters it draws at random). The gateway writes it nowhere and passes
it to no kit; a message that shows it in `Kition-Host-Token` may send `{"origin":"system"}` in
`Kition-Mcp-Options`, and then its `<prefix>_run` steps are the app's own changes: no step in any
undo history, never refused once after a change made outside, and the open editor says the app
made them ("Edited by the app (emailsync)"). The steps are written as `<prefix>_commands` lists
them, for an open file as for a closed one. A system write takes no draft, no undo or redo step
and no `<prefix>_batch`. The lockfile's token, which every relaying `kition mcp` reads, does not
allow it. See [hosts.md](hosts.md#a-desktop-app-on-the-gateway).

### Editor packages

A kit's editor package is its own editor and engine, as a page loads it in a frame over the Kit UI
protocol; the fonts and other files it takes come from [packages of their own](distribution.md)
(the editor is the npm package `@kition/<kit>` at the kit's version, which the kit
repository publishes; the index lists it as the version's `ui`). `kition kit install` and `kition
kit upgrade` install it with the kit from [the registries](#the-registries), checked against the
size and integrity the index gives (refused, and nothing installed, on any difference, or when it
is not that kit version's editor), into
`kits/<kit>/ui/<version>/`; an upgrade removes the older editors with the older versions, and
`kition kit remove` removes them all. The gateway installs a kit's editor the first time its page
opens a file of the kit (the page shows the download's progress), as the version of the kit in use,
or the newest the index offers when none is installed. `kition kit list` shows it (`EDITOR`:
`installed`, `missing`, `none` when the index has none, `-` when the kit is not installed, `in Kition
Desktop` when only the app has it), and so do `kition kit info` and
`kition doctor` (`editor <kit>`, for information).

## When something is wrong

`kition doctor` checks, in order:

- `kition`'s version, its Kit Process Protocol and the index format it reads;
- the Kition home, and whether a file can be written in it (or, when it is not made yet, in the
  folder it would be made in);
- whether the folder holding this `kition` is on the `PATH`, with the line to add when it is not.
  Installed with `npm install -g @kition/cli`, the folder checked is npm's folder of commands, which
  holds npm's `kition` command, not the folder inside `node_modules` that holds the executable.
  Run through `npx`, or from a project's `node_modules`, there is no `kition` command on the `PATH`
  to check: the check says so, for information, with `npm install -g @kition/cli` as the way to one;
- whether the kit index can be read now; when it cannot, how old the copy kept from the last read
  is (a warning), or that there is none (a failure);
- each installed kit in use, started as a host starts it and asked `kit.initialize`: the version
  it answers, or why it did not start (an answer that is not its `kit.json`'s id and version is a
  failure too);
- each installed kit's editor package (for information: the agent's tools do not need it; the
  gateway installs it when its page first opens the kit);
- which `kition gateway`s run, for which workspace, and how many lockfiles gateways that stopped
  left (the next gateway for that workspace replaces them), for information;
- which agents have `kition` registered (Claude Code and Codex through `claude mcp get kition`
  and `codex mcp get kition`; Cursor's two files), for information.

```text
$ kition doctor
kition 0.2.2026123007 (kit protocol kition-kit/1, index format 1) on darwin-arm64
ok    home          /Users/me/.kition (writable)
fail  PATH          /Users/me/.kition/bin (this kition's folder) is not on the PATH
                    fix: export PATH="/Users/me/.kition/bin:$PATH"   (add the line to your shell's profile, ~/.zshrc or ~/.bashrc)
info  registries    kits and the index come from https://registry.npmjs.org/, https://registry.npmmirror.com/
ok    index         npm:@kition/kits: read now, 16 kits
ok    kit note      0.2.0 answers kit.initialize (/Users/me/.kition/kits/note/0.2.0/kition-note)
ok    agent claude  Claude Code: kition registered: ...
info  agent codex   Codex: not here (no `codex` on the PATH)
info  agent cursor  Cursor: kition is not registered (kition agent add cursor)
1 check failed
```

Each failed check ends with the command that fixes it, and the exit status is 1 when any check
failed. `--json` prints `version`, `protocol`, `platform`, `home`, `ok` and `checks`, each with
`name`, `status` (`ok`, `warn`, `fail` or `info`), `detail` and `fix`.

## The store

The Kition home is `~/.kition` on every system (`%USERPROFILE%\.kition` on Windows), or the folder
`KITION_HOME` names:

```text
~/.kition/
  bin/                        kition itself, when an installer put it there
  kits/<kit>/<version>/       an installed kit version: kit.json and kition-<kit> (.exe on Windows),
                              and agent/guide.md and agent/checks.json when the kit has them
  kits/<kit>/pinned           optional: the version to use instead of the newest (one line)
  resources/<kind>/           the fonts and other files the kits bring, once for all of them, each
                              named by its content (fonts/<sha256>.ttf)
  cache/kits-index-<id>.json  the kit index as last read from each address
  locks/<kit>.lock            held by the program that changes the kit; others wait
  kept/                       what was in the place of a version that is installed or removed; kition deletes
                              none of it
  tmp/                        downloads and unpacking in progress; never read as kits
```

- **Installed** is a complete folder: `kits/<kit>/<version>/` whose `kit.json` has the id
  `kit.<kit>` and the version of the folder's name, with the executable its `headless.executable`
  names beside it. Anything else is not a kit and is left alone; when the version of that folder is
  installed, or the kit is removed, what was there moves to `kept/`, and `kition` says so.
- **In use** is the version `pinned` names, when that version is installed; otherwise the newest
  installed version (semver).
- **Installing** downloads the kit's npm package for this platform into `tmp/` from
  [the registries](#the-registries), checks its size and integrity against the index, unpacks it
  there, checks its `package.json` (the package and version the index names) and the unpacked
  `kit.json` (id, version, protocol, executable) against the index, and moves the finished
  folder to `kits/<kit>/<version>/` with one rename. An archive entry that is not a plain file or folder (a link, a device) or whose path leaves the folder (`..`, an
  absolute path) refuses the whole archive. A failed or interrupted install leaves nothing in
  `kits/`; the folder it left in `tmp/` is deleted by an install a day later. Such a folder has a file
  `.kition-work` in it; nothing else there is deleted for its age. A `tmp/` that is a link is refused, for
  a kit, its editor, the index and the files the kits share alike, and by the install scripts. Two programs installing the same version
  at once both end with the one folder that was renamed into place first.
- **Removing** moves the kit's folder (or one version's) out of `kits/` with one rename and then
  deletes it. A file there that is no part of the store is somebody's: `kit remove` names it and
  removes nothing until it is elsewhere. On Windows a version a running program uses cannot be moved: `kit remove` says to
  close it; `kit upgrade` leaves the old version and removes it next time.
- There are no links, so the store works the same on every system. A kit's folder that is a link is read,
  and nothing changes in the folder it leads to: an install, a pin, an upgrade and a removal are refused.

**Kition Desktop** carries its kits' editors inside it, without the executables `kition` runs. Those it
downloads into this store (Settings › Kits), each at the version of the app's editor. An app that says
in `kits/host.json` which versions it uses has its kits in `kit list`, and `kition` downloads the same
versions; a kit that the app does not have does not appear in it.

**Another program adding a kit** does what `kition` does: it builds the
complete version folder somewhere on the same volume (the home's `tmp/` is meant for it) and renames
it to `kits/<kit>/<version>/`. `kition` sees it at once: `kit list`, and the next `kition mcp`.

## The kit index

The index is one JSON file described by [`schemas/kits-index.schema.json`](../../schemas/kits-index.schema.json).
This example uses illustrative sizes and omits the integrity hashes.

```json
{
  "schemaVersion": 1,
  "kits": {
    "note": {
      "id": "kit.note",
      "name": "Note",
      "extensions": ["md", "markdown"],
      "versions": {
        "0.2.0": {
          "protocol": "kition-kit/1",
          "platforms": {
            "darwin-arm64": { "package": "@kition/note-darwin-arm64", "size": 11534336, "integrity": "sha512-<88 base64 characters>" },
            "linux-x64": { "package": "@kition/note-linux-x64", "size": 12058624, "integrity": "sha512-<88 base64 characters>" }
          },
          "ui": { "package": "@kition/note", "size": 9437184, "integrity": "sha512-<88 base64 characters>" }
        }
      }
    }
  }
}
```

- `kits` is keyed by the short name; `id` is `kit.` and that name.
- `extensions` are the kit's `edit` formats, lowercase and without the dot: they choose the kit to
  install for a file.
- `versions` is keyed by semver. `protocol` is the Kit Process Protocol the executable speaks, as
  its `kit.json` says (`headless.protocol`). `kition` installs the newest version that speaks its
  own protocol and has a package for this platform, and refuses another protocol, saying to
  upgrade `kition` when the kit's is newer.
- A version installed here that is newer than every version the index offers (the index went
  back to an older number, or the kit came by `kit add`) stays in use: `kit list` marks it
  `(newer than the index)`, and `kit install <kit>` and `kit upgrade` leave it as it is, saying
  so, and download nothing. `kit install <kit>@<version>` installs and pins an older one.
- Platforms are `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` (glibc) and `win32-x64`,
  as in the SDK release ([distribution.md](distribution.md)). A kit version need not have every
  platform.
- Each entry names an npm package of that version, `@kition/<kit>-<platform>` (the headless
  kit: `kit.json` and the executable `kition-<kit>`, `.exe` on Windows, at the package's top) or
  `@kition/<kit>` (`ui`: the editor, the folder `<kit>-ui/`), with its tarball's size and npm's
  integrity of it. The bytes are refused unless they have both, whichever registry served them.
- `kition` reads the `schemaVersion` it was built for, and asks to be upgraded for a newer one.

The default index is the npm package `@kition/kits`: `kition` reads the metadata of its
`latest` from the first registry that answers, downloads that version from it, checks it against
the integrity the metadata gives, and reads its `kits-index.json`. kition-sdk's `kits-index`
workflow publishes it from the registry metadata of every kit's packages, which each kit
repository publishes on npm: every kit and every version a kit repository has published is in
it, whether or not an SDK release bundles that kit, and a new kit version is in it once a
maintainer runs that workflow
([distribution.md](distribution.md#kit-packages-and-the-kit-index)). `KITION_INDEX` or `--index` name
another index: an address, or a file on this machine (an index you made, a mirror on a shared
drive); its packages still come from the registries. Each good read is kept in `cache/`, so the
installed kits and the last known index stay visible without a network.

## The registries

Kits, their editors, the kit index and the installers' `kition` all come from npm registries, in
this order, each once:

1. `KITION_NPM_REGISTRY`: one address, or several separated by commas;
2. npm's own setting, read without npm: `@kition:registry` (the scope's, with `KITION_NPM_SCOPE`) from the `.npmrc` (the file
   `npm_config_userconfig` names, else `~/.npmrc`), else `npm_config_registry`, else that file's
   `registry` (quotes taken off, `${VAR}` expanded);
3. `https://registry.npmjs.org/`;
4. `https://registry.npmmirror.com/`, npmjs.org's mirror, reachable from mainland China.

A registry that does not connect within 5 seconds, answers an error, or lacks the package passes
to the next. A download cut in the middle resumes once from where it stopped (an HTTP range),
else passes to the next registry. The bytes are always checked against the size and integrity the
index (or, for the index itself and the installers, the registry's metadata) gives, whatever
registry served them; a registry serving other bytes is refused and the next one tried. When none
serves it, the message names every registry tried and why. The index decides which packages are
installed, and nothing but the registry's own metadata vouches for it: the first registry that
answers for the index is trusted, so name only registries you trust. `kition doctor` lists the
registries it uses. Proxies come from `HTTPS_PROXY` and the others below; no token is sent, as every
`@kition` package is public.

## Environment

| Variable | Meaning |
| --- | --- |
| `KITION_HOME` | The Kition home, instead of `~/.kition` |
| `KITION_INDEX` | The kit index: an `https` address or a file, instead of the npm package `@kition/kits` |
| `KITION_NPM_REGISTRY` | npm registries to try first, separated by commas ([the registries](#the-registries)) |
| `KITION_NPM_SCOPE` | The npm scope of the kits and the kit index, instead of `@kition`; its packages are named as `@kition`'s, `<scope>/<kit>-<platform>`, `<scope>/<kit>` and `<scope>/kits` (the index), and only its packages are accepted |
| `npm_config_registry`, `npm_config_userconfig` | npm's own settings, read as npm reads them ([the registries](#the-registries)) |
| `KITION_KIT_<KIT>_BINARY` | A kit executable to use instead of the store's (development builds) |
| `KITION_DOCUMENT_PASSWORD` | The password `kition mcp` and `kition gateway` open encrypted files with ([in agents](agent.md)): no option, call or file takes one |
| `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY` | Proxies for reading the index and downloading kits and editors (lowercase forms too). `ALL_PROXY` comes first, and may name a SOCKS proxy (`socks5://127.0.0.1:1080`; `socks5h://` has the proxy look names up) |

Downloads use HTTPS (rustls) and trust the certificates the system trusts, among them a company's own
that its proxy signs with: on macOS the keychain, on Windows the certificate store, on Linux the
system's certificate files, or the ones `SSL_CERT_FILE` and `SSL_CERT_DIR` name. A Linux system with
no store of them at all, as a small container image, gets the Mozilla ones built into `kition`. Those
do not stand in for a store that is there, or that a variable names, and does not load: the download
fails and says so.

## Building it

```sh
cargo build --release -p kition-cli        # target/release/kition
cargo build --profile dist -p kition-cli   # target/dist/kition, as released: LTO, stripped
```

`kition --version` is the crate's version, which is the SDK's (`sdk.json`): they are bumped
together.

## The store in another program

A program with editors of its own can keep the kits' programs in the same store, so that what it
downloads `kition` uses, and the other way round. `kition_cli::shelf` is the store for such a host,
without the rest of `kition` (`default-features = false`):

```rust
let shelf = Shelf::new(Home::from_env()?, registry::configured(), kits);
let state = shelf.state();  // every kit of the host: absent, ready, outdated, downloading, failed
shelf.install("doc")?;      // starts the download; the state says how far it is
shelf.remove("doc")?;
```

`kits` are the kits the host ships an editor of, each with that editor's version and the npm package,
size and integrity of its program for each platform. A download gets that program and no other, so a
file comes out the same whether its editor is open or not, and the state needs no network. The version
a person chose with `kition kit install <kit>@<version>`, or a newer one, stays.
`Shelf::files` lists the files the kits share, and `Shelf::clean` removes those neither the host nor
an installed kit lists.
