# kition-affinity

Reads what every native Affinity document is made of (`.af`, and `.afdesign`, `.afphoto`, `.afpub`
from Affinity 1 and 2), for the kits that import one. It does not know what a page, a shape or a
paint is: each kit maps the objects to its own document in its own crate, with its own tests on
public files. It does not write Affinity files.

| Module | What it reads |
| --- | --- |
| `container` | The archive: the header, the chain of file tables (one per save), and entries checked against their CRC-32 and size, within `Limits` |
| `stream` | The tagged object stream in `doc.dat`: objects, shared objects and links, fields that name their own type |
| (methods of `stream::Stream`) | Typed reads of a field: `None` when it is missing or has another type |
| `preview` | The PNG Affinity embeds: its own render of the document |
| `synth` (feature) | Archives and streams made in code, for tests and fuzz seeds; not an exporter |

## Provenance

Affinity has no published file-format specification, so this reader is built only from a public
description of the format and from public files, never from Affinity itself.

* **No Affinity software.** Affinity was never downloaded, installed, run, scripted, screenshotted or
  disassembled for this work, and nothing from an Affinity installation (program code, resources,
  presets, fonts, colour profiles) was read. No file was made with Affinity for it: every sample
  is a document its author published.
* **A public, permissively licensed description.** The container and object-stream layout was
  learned from [VMDevCpp/afread](https://github.com/VMDevCpp/afread) (MIT, at
  `04b672334a43e3e37ded6b5ffc57af231d589774`, written for container versions 7–11) and re-described
  in our own words before this Rust code was written; no code was translated. No GPL/AGPL code was
  read.
* **Every structure checked against public files.** afread doesn't say how its author learned the
  format, so nothing here rests on it alone: each structure the reader relies on is confirmed by
  public documents saved by Affinity 1.x, 2.x and 3.x. Every archive entry carries a CRC-32 that must
  match, and every field in the object stream names its own type, so a misread layout fails loudly
  instead of producing plausible wrong data.
* **Nothing of Affinity's is in this repository**: no program code, assets or documents.

## Embedded preview

`preview(bytes)` reads only the thumbnail record the header's offset 24 points to (the same in
container versions 8 to 12); it never scans for PNG signatures. All integers are little-endian.

| Record offset | Size | Observed value |
|---|---:|---|
| 0 | 8 | `ffffffff` followed by `Thmb` |
| 8 | 4 | Record version 1 |
| 12 | 4 | PNG byte length + 13 |
| 16 | 4 | PNG start offset 29 |
| 20 | 4 | Zero |
| 24 | 4 | PNG byte length |
| 28 | 1 | PNG encoding 1 |
| 29 | declared length | Exactly one PNG |

The PNG is limited to 16 MiB and 4096 pixels a side. IHDR must come first and be unique, IDAT
chunks contiguous, an optional PLTE unique and before IDAT, every chunk CRC must match and IEND must
end the file; compressed metadata (`zTXt`, `iTXt`, `iCCP`), APNG chunks and unknown critical chunks
are rejected. The kit decodes it, with its own allocation limit.

## Safety limits

Every size is checked before it is allocated: 256 MiB per archive entry and 1 GiB per import by
default (`Limits`), a 64 MiB zstd window, 4096 saved revisions, array lengths no longer than the
bytes left, 16 777 216 decoded values per document stream (fields and array elements together, counted
before anything is allocated: a value takes about 40 bytes in memory however few it took in the
file), and 384 levels of object nesting. Every archive entry's CRC-32 and size must match. Malformed
input returns an `Error`; the crate has no panics outside tests.

## Privacy

Affinity documents can hold the folder they were saved in, user names, original image paths and XMP
metadata. A kit that maps the stream does not import those fields.
