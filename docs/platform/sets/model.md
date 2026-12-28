---
layer: contract
summary: The Kit Data Model's M and C rules: three kinds of change, schema, stored values, identity, transactions and undo, exchange, content encoding, files.
read-when: You change kition-kdm, a kit's model schema, its stored values or content encoding, or how transactions and undo behave.
rules: C1-C16
deeper: ../data-model.md, ../data-architecture.md, object-model.md
---

# `KitModel 1.2`: the Kit Data Model

field metadata: number/integer definitions accept inclusive
`minimum`/`maximum` and positive `multipleOf` (zero-based). A value outside
these limits is invalid. `label` is an optional human field label, used as
the true-state wording of a boolean. These annotations change no stored
representation; both implementations retain them in model describe.

extends numeric limits to `json` fields. Bounds on the field require
a numeric JSON value; `members: { roughness: { minimum: 0, maximum: 1 } }`
instead constrains present immediate numeric members of an object value.
Members stay optional and other members unrestricted. The KDM
validates whole-value writes and writes through a JSON path against the same
definition, atomically. These are schema metadata, with no stored-format or
schema-version change. Explicit Rust `FieldDef` literals add `members`.

The core every other set builds on: a kit's document as typed objects whose every change is a transaction, applied in one order, exported to the KDM states that follow it, and undone per author.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be read as described in RFC 2119.

| Version | Adds |
| --- | --- |
| `KitModel 1.0` | The schema, identity, transactions and origins, per-KDM-state undo, exchange, snapshots, schema evolution, comments |
| `KitModel 1.1` | Undo scopes (M12a): on one KDM state, a person's undo and an agent's undo each take back only their own steps |
| `KitModel 1.2` | The content encoding (C1 to C16, moved here from the data model, unchanged), files (M25 to M27), stored values (M28, M29), asset references (M30), described `json` values (M31), bookkeeping fields (M4d) |

## Three kinds of change

| Kind | What it is | Exported as a change | Undoable |
| --- | --- | --- | --- |
| **Command** | A named intent with a parameter schema (`slide.duplicate`). Resolves its targets and emits one transaction | No (its label is recorded with the transaction) | Through its transaction |
| **Transaction** | The atomic group of KDM operations a command produces, with an origin | Yes | Yes, as one step |
| **View operation** | Selection, caret, scroll, zoom, active tool, panel state | No; selection and caret are reported to the host as [`KitPointer 1.0`](pointer.md) selections | No |

- **M1** Every change to persistent document state MUST be a transaction:
  typing, dragging, inking, menus, scripts, extensions, imports, and agents.
- **M2** View operations MUST NOT be stored in the KDM.
- **M3** A command MUST resolve every target to object ids before it emits
  operations; replaying a command name against another session's selection
  is not a valid change.

## Schema

A kit on the KDM ships `model/schema.json`:

```json
{
  "kdm": 1,
  "kit": "kit.example",
  "schemaVersion": 1,
  "root": "Page",
  "types": {
    "Page": { "fields": { "title": { "kind": "string" }, "shapes": { "kind": "list", "of": "Shape" } } },
    "Shape": { "fields": { "x": { "kind": "number" }, "label": { "kind": "text" } } }
  }
}
```

| Field kind | Holds |
| --- | --- |
| `string`, `number`, `integer`, `boolean` | One value |
| `enum` | One of `values` |
| `json` | Any JSON value, replaced whole; use it for coupled values (a transform) |
| `blob` | An asset reference (M30) |
| `ref` | The id of an object of type `of`; a dangling reference is a validation state |
| `text` | Unicode text, with the `marks` it declares (rich-text runs, M19) |
| `list` | Ordered ids of objects of type `of`, with moves |
| `tree` | Nodes in order under parents, each naming one object of type `of` (M10b) |
| `map` | String keys to JSON values |

- **M4** `kdm` MUST be `1`. Type and field names starting with `$` are
  reserved: a schema that declares one is refused. `ref`, `list`, and `tree` MUST name a declared type in `of`, and
  only they take `of`; an `enum` MUST list `values`, and only it takes
  `values`. Fields are required unless `optional`. `integer` values MUST be
  exact in every implementation (|v| ≤ 2^53). A field MAY take `readOnly`
  and a type `readOnly` or `readOnlyWhen` ([`KitObjectModel 1.0`](object-model.md), OM8), and a type
  `toolId` (`{ field, prefix?, parent? }`, OM9: the read-only field holding
  the id the kit's tools give its objects); they bind the object model only.
- **M4b** Every stored value (register fields, `json` and `blob` values,
  and `map` values) MUST be plain JSON: null, booleans, strings, finite
  numbers, arrays, and objects, so every implementation reads the same value.
  Integer-typed values (a Rust `i64`, a JSON integer) MUST lie within ±2^53;
  doubles of any finite magnitude are allowed. An object key named
  `__proto__` is refused at any depth inside a value. Binary values, dates,
  NaN, and infinities are refused. (Map keys, type names, and field names
  named `__proto__` are allowed: implementations read them key by key.)
- **M4c** A `text` field MAY declare `marks`, the run properties its
  characters carry (bold, a font, a link, an object anchor), each with how it
  grows when text is typed at a marked range's end:

  ```json
  "text": { "kind": "text", "marks": { "bold": { "expand": "after" }, "link": { "expand": "none" } } }
  ```

  `expand` is `after` (text typed right after the range takes the mark: bold,
  italic), `before`, `both`, or `none` (links, anchors); it is required. The
  definition's other keys describe the mark's value as a member's are
  described (M31): `type`, `unit`, `values`, numeric limits, `default` and
  `description` (`"size": { "expand": "after", "unit": "pt" }`); a mark is
  never `optional` or `nullable`. Only `text` fields take
  `marks`. A mark key is not empty, does not start with `$`, holds no `:`,
  and is not `__proto__`; one key has one `expand` across the whole schema.
  A schema that breaks any of these is refused.
- **M4a** A `ref`, `list`, or `tree` target that exists MUST have the type
  named by `of`; a missing target is allowed (a dangling reference is a
  validation state).
- **M4d** *(1.2)* A field MAY take `"bookkeeping": true`: the kit keeps it
  for its own records rather than as what a write did, such as a time it
  stamps on every write (`createdAt`, `updatedAt`) in the same transaction:

  ```json
  "updatedAt": { "kind": "string", "optional": true, "bookkeeping": true }
  ```

  A bookkeeping field is stored, validated, synced, undone and saved like any
  other field, but it is no content: change sets leave it out, and it refuses
  no merge. Of two values that stand in time, dates in UTC or numbers, the later
  one stays, and one that stands in time over one that does not: when a draft's
  merge finds that both sides stamped an object (data model 6.6, D3), and in
  live editing (L5), where neither a co-editor whose clock is slow nor an undo
  takes a time back. So such a number only grows, and after a stamp from a clock
  that is fast the writes of the others do not move the time until their clocks
  have passed it. A kit writes such a field with `Tx::stamp`, which leaves a
  later one as it is, and so does `Tx::set` in live editing. The KDM stamps nothing by itself: in live editing a kit
  that wants the time of an undo or a redo stamps it as a write of its own.
  Outside live editing an undo gives back the state before the step, the stamp
  included. Every change set an
  implementation answers (a write's receipt, `changes_since` and the Kit
  Process Protocol's `model.changes`; a draft's comparison, `compare_changes`;
  a merge's summary, `diff_since`; two reads of a file compared,
  `diff_read_again`) drops it from a created object's `fields` and `values`,
  from a changed object's `fields` and `edits` (a path inside it,
  `stamp.at`, too), from `texts`, and from the values kept of a deleted
  object; an object left with no field reported is not in `changed`. So a
  write that also stamps such a field answers the change set of the write
  without the stamp, and a write that only stamps answers an empty one.
  `diff_states`, which reads no schema, keeps it until
  `StateDiff::without_bookkeeping(schema)` takes it out (before
  `with_tool_ids`). For the same reason no comparison of two documents
  reads it: two reads compared, or a replayed document compared with the
  one it replays (verification, scoring, an environment's check that a
  creation receipt remakes the objects), are the same when only bookkeeping
  fields differ, and reads whose objects are paired by content pair them
  without it. A replay stamps its own times, so it does not give the
  field when it creates an object. A schema rebuilt from `model/describe`
  keeps the flag, so every comparison made with it leaves the field out.
  Only fields that hold a value take it: a `list` or
  `tree` field, or a `ref` or `map` declared `owns` (whose items are told
  as objects of their own), with `bookkeeping` makes the schema refused.
  `model/describe` gives it on the field (`"bookkeeping": true`);
  `Schema::is_bookkeeping` (`FieldDef::bookkeeping` in `@kition/sdk/kdm`)
  answers it. It is schema metadata: no stored representation and no
  schema version changes.
- **M4e** *(1.2)* A `map` that owns nothing MAY take `"perWriter": true`: every
  key is one writer's own entry, which only that writer writes, such as the
  register of the ids each session's range has issued (`keys.<slot>`, the next
  id the slot mints):

  ```json
  "keys": { "kind": "map", "perWriter": true, "entries": { "*": { "kind": "integer" } } }
  ```

  No two writers write one entry, so no update is lost there: Kition's agent
  guard never counts a change of an entry (`keys.192089`) as a change of the
  object's content, and a step that names no object and states no premise may
  write it. The same holds, without a declaration, for an object's tool-id field
  (`toolId.field`) filled in where it held none (`key`: null -> 1655177217): the
  object's own identity, issued once. Change sets still tell both. Any other
  map, an owning one, or a field of another kind with `perWriter` makes the
  schema refused; `model/describe` gives it on the field. It is schema
  metadata: no stored representation and no schema version changes.
- **M5** `schemaVersion` MUST increase when the schema changes. KDM states
  preserve fields they do not know. A document records the `kdm` version and,
  in `meta.schemaVersion`, its minimum schema version (M20): the version it
  was created with, raised only by a migration. A KDM state MUST refuse to load
  a document of another `kdm` version or one whose minimum schema version is
  newer than its schema; M20 also checks imported changes. Reads MUST
  tolerate objects of undeclared types (read as their `$type` only). A new
  schema version MAY add fields of any kind to existing types: an object
  that does not hold a field reads it as empty (`null` for a register, an
  empty text, list, map or tree), and a container field is made by its first
  write.
- **M5a** Author schema version: every commit records, after its origin,
  the schema version of the KDM state that made it: the commit message is
  `[kind, principal, label, schemaVersion]` (`Origin::encode_commit` and
  `Origin::decode_commit`, `encodeCommit` and `decodeCommit` in
  TypeScript), carried in each change and never in a file.
  `author_schema_version()` (`authorSchemaVersion()` on an engine) answers
  the newest one among the changes a KDM state applied in its session, or the
  one its snapshot records. A KDM state holding changes
  written under a newer schema than its own keeps working: it preserves what
  it does not know (M5), and objects of types its schema lacks read as their
  `$type` only and refuse writes (`unknown-type`), so edits are blocked only
  for them. A host tells the person that a newer kit edited the document and
  offers the update, in a notice that does not block editing; an embedded
  kit's editor reports it to its host (Kit UI protocol `document/schema`). When a newer kit's migration raised the minimum schema
  version (M20), the import is refused instead: the host keeps the document
  read-only, as it last read it, until the kit is updated.
- **M6** Check a schema with `cargo run -p kition-kdm --example check-schema -- model/schema.json`.
- **M30** *(1.2)* A document names bytes it does not hold (a picture, a clip,
  a font, a kept package part) by an **asset reference**, one object in every
  kit:

  ```json
  { "asset": "kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "mime": "image/png", "name": "photo.png", "size": 48213 }
  ```

  `asset` is `kition-asset:` followed by the SHA-256 of the bytes as 64
  lower-case hexadecimal characters; `mime` is required and not empty;
  `name` (the name the bytes had where they were added) and `size` (bytes, a
  whole number) are optional. A kit MAY add members that describe the bytes
  for its own use (pixel size, duration) and names them in its format page;
  it MUST NOT wrap the reference in another shape or write the bare string in
  a `json` value. A document never holds asset bytes, a path or a web address
  in place of a reference. The `blob` field kind holds an asset reference,
  and a write of any other value to a `blob` field is refused
  (`invalid-value`); so does a `json` value that names bytes. In a text
  format the reference is the bare URL `kition-asset:<sha256>` in that
  format's own link syntax. `kition_kdm::asset` (`AssetRef`,
  `is_asset_ref_value`) and `@kition/sdk/kdm` (`AssetRef`, `isAssetRef`,
  `assetRefOf`) implement it; `@kition/base/editor`'s `putAssetRef` keeps
  bytes in the host's store (Kit UI protocol section 7k) and answers one.
- **M31** *(1.2)* Described values. A `json` field, a `map` field and a mark
  MAY declare the shape of their value, so a schema says what a file holds
  without reading the kit's code:

  ```json
  "xfrm":   { "kind": "json", "type": "office.Frame" },
  "look":   { "kind": "map",  "entries": { "fill": { "type": "office.Fill" }, "line": { "type": "office.Stroke" } } },
  "margin": { "kind": "json", "members": { "left": { "unit": "pt", "minimum": 0 }, "top": { "unit": "pt", "minimum": 0 } } }
  ```

  `type` names a shared type: `kdm.AssetRef` (M30), `kdm.Color` and
  `kdm.Tick` (M29), `kdm.Beat` and `kdm.MusicMap` (M29), `kdm.CommentAnchor` and `kdm.CommentMentions` (M23), `kdm.Link`
  ([`KitLinks`](links.md) LR-S1), or a type of a set the
  kit declares (`office.Fill`, `office.Stroke`, ... from
  [`KitDrawing`](drawing.md)), or a part of one, its name and one or more
  upper camel case segments (`office.Chart.Series`). `members` (since 1.1, for numeric limits)
  lists an object's members; a member also takes `type`, `unit` (`pt`,
  `deg`, `ratio`, `ms`, `tick`, `beat`, `px`, `m`, M29, or a unit the schema declares in
  `units`, below), `values` (the words of an enumerated member, M28(b); a
  word may be the empty string, a member that is `""` when it is none of the
  others, except a mark's word), `optional`, `default` and `description`. `entries` does
  the same for the keys of a `map`. A mark takes the same keys as a member
  beside `expand` (M4c), except `optional` and `nullable`, so a scalar mark
  says what it holds (`"size": { "expand": "after", "unit": "pt" }`,
  `"strike": { "expand": "after", "values": ["none", "single", "double"] }`).
  A name a schema gives in `type` that is not a shared type nor one of its
  `definitions` (below), a `unit` not in
  this list nor the schema's `units`, or a `values` that is not a list of strings makes the schema
  refused; so does `type` on a field that is not `json` or `map`, `entries`
  on one that is not a `map`, and numeric limits in `entries` (they go in
  `members`). These annotations change no stored representation and no
  value's validity beyond the numeric limits of 1.1: a member described by
  `type` or `values` and without limits is not required to be a number. The
  shared type names are `kition_kdm::SHARED_TYPES` (`@kition/sdk/kdm`'s
  `SHARED_TYPES`), the units `UNITS`; `Schema::undescribed` (`undescribed`)
  lists what has no described shape: a `json` field without `type`,
  `members` or a description of its whole value (below), a `map` field
  without `type`, `entries`, `prefixes`, `entriesType` or `members`, and a mark
  that gives neither `type` nor a `unit`, `values` or numeric limits
  (`MarkDef::is_described`, `saysWhat`). `check-schema` (M6) reports
  every one of them; a kit's schema is complete when there are none.

  A description (of a member, an entry, a mark, or a shared type) MAY also
  give the shape of a value that is not a number:

  | Key | Says |
  | --- | --- |
  | `kind` | `string`, `number`, `integer`, `boolean`, `object`, `array` or `any`. Left out, it follows from the other keys: a string for `values`, `format`, `minLength` or `maxLength`, an object for `members` or `tag`, an array for `items` or `tuple`, the kind of `const`, a number for numeric limits or for a `unit` without a `type`; a description that says none of these is any value |
  | `const` | the one value the member holds (`{"none": true}`'s `true`) |
  | `format` | the form of a string: `rgb` (`#RRGGBB`), `assetUrl` (`kition-asset:` and a SHA-256), `char` (one character), `nonEmpty`, `hex` (hexadecimal digits, `0`-`9` and `a`-`f` in either case, at least one: a digest, a fingerprint, bytes as text), `date` (an ISO 8601 UTC date as M29 writes one: `2026-12-06`, or a date and time ending in `Z`, `2026-12-06T10:00:00Z`, with an optional fraction of a second) |
  | `minLength`, `maxLength` | the fewest and the most characters of a string (`"format": "hex", "minLength": 16, "maxLength": 16` for 16 hexadecimal digits) |
  | `unit` | beside a `type`, the unit of the numbers the type holds (`{ "type": "Vector", "unit": "m" }` for a point `[x, y]` in metres): the value is then of its type's kind, not a number |
  | `members` | an object's members by name, each a description; `*` describes every member and admits names the description does not list |
  | `items` | every item of an array |
  | `tuple` | an array of exactly these items, in order (`[left, top, right, bottom]`) |
  | `oneOf` | alternatives of different kinds of value (a string or an object); the value's kind picks one |
  | `tag`, `variants` | the shapes a value takes, by name, each a description checked together with the one that lists it: by the word in the member `tag` names (`"tag": "kind"`); without `tag`, by the one member an object holds that names a variant (`{"gradient": ...}`, M28(c)), or by an array's first item (`["lumMod", 0.75]`); the variant `*` is a value that names none |

  A field's own `members` keep their 1.1 form, keyed by path (`a`, `a.b`,
  `a[]`, `*`); a member's `members` are keyed by name.

  A field also describes values that are not objects of named members:

  | Key | On | Says |
  | --- | --- | --- |
  | `items`, `tuple`, `oneOf`, `tag` and `variants`, `const`, `format`, `values` | `json` | the field's whole value, as a member's same keys say a member's: `"embeddedFonts": { "kind": "json", "items": { "type": "EmbeddedFont" } }`, `"background": { "kind": "json", "tag": "kind", "variants": { "fill": { ... }, "ref": { ... } } }` |
  | `valueKind` | `json` | the whole value's kind, as a member's `kind` (the field's own `kind` is `json`) |
  | `minLength`, `maxLength` | `json` | the length of the field's string value, as a member's |
  | `unit` | `number`, `integer`, `json` | the unit of the field's number (`"rotation": { "kind": "number", "unit": "deg" }`), as a member's `unit`; on a `json` field beside its `type`, that of the numbers the type holds |
  | `prefixes` | `json`, `map` | by prefix, the members or keys whose names start with it, each a description: `"prefixes": { "stroke:": { "type": "InkEntry" } }` describes `stroke:<digest>:<n>`. A name `members` or `entries` lists takes that description instead; of several prefixes a name starts with, the longest describes it. Like `members`, `prefixes` close the object. A member description takes `prefixes` too |
  | `entriesType` | `map` | the shared type or definition whose members the map's entries are: the map read as one object is a value of it (`"parts": { "kind": "map", "entriesType": "office.Chart" }`); `entries` beside it add the kit's own keys |
  | `description` | any | what the field holds, for the format page |

  A schema MAY define its own value shapes once, in a top-level
  `definitions` object, and name them by `type` anywhere a shared type can
  be named (a field's `type` or `entriesType`, a member, an entry, a mark,
  another definition):

  ```json
  "definitions": {
    "Group": { "members": { "name": { "kind": "string" }, "children": { "items": { "type": "Group" }, "optional": true } } }
  }
  ```

  A schema MAY declare the units of its domain (M29) in a top-level `units`
  object, each with a `description` for the format page, and name them in
  any `unit` beside M29's:

  ```json
  "units": { "du": { "description": "a drawing unit, the length the file's units name" }, "pulse": { "description": "a step of the plotter's motor" } }
  ```

  A unit's name is a word of ASCII letters, digits and `_` starting with a
  letter and is never one of M29's (`pt`, `deg`, ...); a unit declaration
  holds only `description`. `Schema::units` (`@kition/sdk/kdm`: `units`) holds
  them and `Schema::knows_unit` answers whether a `unit` names one. The SDK
  knows no kit's units: each kit declares its own.

  A definition is a description in the member language; it may name itself,
  so a recursive value (a group's children) is described. Its name is a word
  of ASCII letters, digits and `_` starting with a letter, alone (`Group`) or
  after the kit's name and a `.` (`kit.slide.Group`); it is never in a shared
  type's namespace (`office.`, `kdm.`) and never an object type's name. A
  `type` that is neither a shared type (or a part of one) nor a definition
  makes the schema refused, as before; a part of a shared type that the
  published definitions lack, in a field or in a definition, is reported as
  unresolved (`SharedTypes::unresolved`: `Type.field: name`,
  `definitions.Name: name`). `Schema::undescribed` counts a `json` field with
  any of the whole-value keys, and a `map` field with `prefixes` or
  `entriesType`, as described. A schema whose
  descriptions contradict themselves (two kinds, `tag` without `variants`,
  `items` with `tuple`, alternatives of one kind) is refused. On a write,
  only numeric limits are checked (1.1); the rest is checked against a
  document's content:

  - **Conformance.** A kit's content conforms when every object's type is
    declared, every field it holds is declared and has its kind's value, and
    every described value has the described shape. A described member is
    required unless it is `optional` or has a `default`; a description that
    lists `members` is closed (a member it does not name is a violation)
    unless it lists `*`. A `json` field with both `type` and `members` takes
    both: the type's members and the kit's own beside them (an asset
    reference's pixel size, M30). A `format` (`hex`, `date`, ...) and a
    string's `minLength` and `maxLength` are checked. A unit is documentation
    and is not checked; a field left out is not a violation (M5).
  - **M31a** *Told, not refused.* A document that does not conform still
    opens and saves the same bytes (C9). What the schema does not declare (a
    type, a field, a mark) is another version's and is no fault. A declared
    field of a declared type holding a value the schema does not allow is
    told: `KdmState::invalid_values` lists such values with the object, the
    path, what is stored and what is expected, and a kit's diagnostics carry
    them (`KitAgent` A21a). This covers the shared types too: a comment's
    `author`, `mentions` or `resolved` of another kind is read as empty or
    unresolved, and told here. A violation says which it is by its `kind`
    (`Undeclared`, `Value`, or `Schema` for a definition that cannot be
    checked), never only by its message.
  - The shared types' definitions are published in this language as
    `schemas/shared-types.json` (`kition_kdm::conformance::SharedTypes`).
    `kition_kdm::conformance::validate_content` checks a content against a
    schema and those definitions and reports each violation with its object,
    field and path; `kition_kdm::testing::conformance` does it for a
    KDM state's content, and `check-schema <schema.json> --content
    <content.json>` for a file. A kit's conformance run checks every
    `content.json` it writes this way.

## Stored values

The content encoding fixes how an object table is written. These rules fix
the JSON inside a `json` register, a `map` value and a mark value, in every
kit. A set that defines a type (such as [`KitDrawing`](drawing.md)) states
where its type departs from them; a kit lists its own departures in its
format page.

- **M28** *(1.2)* Value form.
  - (a) Member names are lower camel case (`flipH`, `lineSpacing`).
  - (b) A value that is one of a fixed set of words is a lower camel case
    string of plain words (`"moveAndSize"`, `"thickThin"`, `"shortDot"`),
    never a file format's abbreviation (`"sysDot"`, `"dk1"`), a label, an
    ordinal standing for a word, or a word with underscores or hyphens. A
    file format's spelling appears only in the code that reads and writes
    that format.
  - (c) A value that is one of several shapes is an object told apart by a
    `kind` member naming the shape (`{"kind":"tile","sx":0.5}`), or, where
    the set that defines the type says so, by the one member that names its
    shape (`{"color":{…}}`, `{"gradient":{…}}`, `{"none":true}`). A shape
    without members is `{"kind":"none"}` or `{"none":true}` accordingly.
  - (d) A member that is not set is left out. `null` is never written; a
    reader takes a missing member as not set. A member that holds its default
    is left out where the type's definition says so, so that one state has
    one encoding.
  - (e) A fixed-length tuple of numbers of one meaning MAY be an array
    (`[left, top, right, bottom]`); its order is stated where it is defined.
    Anything else is an object.
- **M29** *(1.2)* Units. A name carries no unit (`duration`, not
  `durationMs`); the unit is in the schema's `unit`. A length is a number in
  the unit of the kit's standard file format, one unit in the whole kit:
  points (1/72 inch, `pt`) in the Office kits (doc, sheet, slide) and the
  print kits (pdf, layout), pixels (`px`) in vector, design, board, html,
  photo, film, motion, note and table, metres (`m`) in scene, and the
  drawing's own unit in cad (a unit its schema declares). A font size follows
  the same format (points in photo too). The pixel size of a bitmap or a
  render is pixels in every kit (`pixelWidth`, `pixelHeight`), and is not a
  second length unit. An angle is a number in degrees, positive from the x
  axis towards the y axis (clockwise where the y axis points down, as on a
  slide or a page; anticlockwise where it points up, as in a drawing). A
  ratio (an opacity, a position along a gradient, a crop, the amount of a
  colour transform, a scale) is a fraction, 1 being 100%. A duration, a
  delay or a position in time is an integer number of milliseconds, except
  in film and motion, where it is `kdm.Tick`: an integer number of ticks,
  254,016,000,000 a second (`tick`), written as a JSON integer within ±2^53
  (about 9.85 hours); a larger value is refused. An agent never writes or
  reads ticks: it gives and gets every such time as one JSON number of
  seconds on the composition's or sequence's time, and Kition converts at
  the agent boundary (the decimal read exactly as the nearest tick; a tick
  read out as the shortest decimal that reads back as it). A kit marks each
  time member of its commands `"unit": "tick"` (or `"x-khp-type":
  "kdm.Tick"`, `kdm.TimeRange`, `kdm.Keys`) and of its schema `unit: tick`
  or `type: kdm.Tick`; a diagnostic gives `target.time` in ticks. A position
  or a length in music that follows the tempo is `kdm.Beat`: an integer
  number of beat units, 10,080 a quarter note (`beat`), within ±65,536
  quarter notes. An agent writes and reads it as one JSON number of quarter
  notes, converted at the same boundary in the same way (the nearest unit,
  a half away from zero; read out with at most five decimals, so a third is
  `0.3333`); a bar and beat (`"2:1"`) or a fraction as text is refused. A
  kit marks it `"unit": "beat"` or `kdm.Beat`; clock time in such a kit, as
  how long a recording sounds, is `kdm.Tick`. `kdm.MusicMap` says how such
  positions fall in time: `tempos` (each a `start`, a `bpm` of quarter
  notes a minute, and `ramp` when the tempo moves evenly to the next one),
  `meters` (each a `start` on a bar line and its `numerator` and
  `denominator`) and named `sections`. The time of a beat is computed from
  it in one way for every kit (`kition_kdm::music_map`), so a kit that
  stores the time of a beat beside the beat stores one fact twice and MUST
  NOT. That way is whole numbers only, a tempo being its `bpm` in
  thousandths, and a division gives the nearest whole number, a half the
  even one. The music is cut into stretches of one tempo. A tempo without
  `ramp` is one stretch, up to the next tempo. One with `ramp` is cut from
  its `start` into steps of a 16th note (2,520 units), the last one shorter
  where the next tempo does not fall on a step, and a step from `a` to `b`
  has the tempo of its middle: that of the ramp's `start` `s`, plus `change ×
  (a + b − 2s)` divided by `2 × (e − s)`, where `e` is the next tempo's
  `start` and `change` that tempo less the ramp's own (a ramp from 120 to
  120.001 in one step moves by half a thousandth, which goes to 0, and one
  from 120.001 to 120.002 by the same: the steps have 120 and 120.001). A
  beat `d` units into a stretch of tempo `t` sounds `d × 1,512,000,000,000`
  divided by `t` ticks after the stretch starts, and the next stretch starts
  at the tick so found of its first beat. A date is an ISO
  8601 UTC string (`2026-12-06`, `2026-12-06T10:00:00Z`; M31's `format`
  `date`). A colour is `kdm.Color` (`{"rgb":"#RRGGBB"}`, a theme slot, a
  process, Lab or spot colour, an index or layer colour, with `alpha` and
  `mods`), never a bare string, an array or fractions. A value whose
  domain has another natural unit (a spreadsheet's column width in
  characters) uses it only for the values of that domain and states it in
  the kit's format page, and a unit that is not one of `pt`, `deg`, `ratio`,
  `ms`, `tick`, `beat`, `px`, `m` the kit declares in its schema's `units` (M31) so
  that a `unit` can name it; it MUST NOT use a file format's internal units
  (EMU, twips, half-points, 1/60,000 degree, 1/1,000 percent) in a stored
  value, except where the set that defines a value says so
  (`KitDrawing`'s preset geometry `adjust` values are DrawingML guide
  values).

  A kit converts at the boundary of an interchange format and rounds a
  stored number to the precision that format holds (for OOXML: whole EMU for
  a length, 1/60,000 degree for an angle, 1/100,000 for a ratio;
  `kition_office_core::stored::quant`), so a value read from a file and
  written back is the same number.

## Identity

- **M7** A document has a `docId` that never changes when its file is renamed
  or moved. Implementations generate a UUID v7 and accept any UUID when
  loading. The `docId` is the KDM state's **internal** id: it tells which
  document a change, a snapshot or a draft belongs to (M17, `WrongDocument`).
  It is not the file's identity: the host gives each file its own id, the
  `fileId` (an embedding page's file id, the workspace index's id in Kition
  Desktop, `kition gateway` and headless; document-data standard D17), and
  keeps a document's data by it. A host never names a file by its `docId`, a
  link never stores one ([`KitLinks 1.0`](links.md) section 2: `target.fileId`),
  and a kit writes it into the KDM content (C2) and a `.k*` container's
  `meta.json` (M26). An interchange format that has a place for private data
  may carry it too (Photo writes it into a private block of a `.psd` or
  `.psb`); a copy of such a file made through `file.fork` gets a new one
  (M7a). Even there it is never the file's identity: that is the host's
  `fileId`.
- **M7a** A copy of a document under a new `docId` is a new document:
  `copy_as_new_document(doc_id, actor)` answers a KDM state of `doc_id` with
  the same objects, ids and values, on a new lineage (M14), with an empty
  change log and empty undo, and refuses (`invalid-value`) the source's own
  `docId`. Copies and their source refuse each other's bytes (M17). Hosts
  use it for templates, copied files and repeated uploads; a fork (A12)
  keeps the `docId` and is merged back, a copy never is. For a kit whose
  files embed the model, a host reads the `docId` a file carries and makes a
  file into a new document through the kit, without knowing its format: the
  Kit Process Protocol's `file.identity` and `file.fork`
  ([section 5.6](../reference/kit-process-protocol.md#56-document-identity-and-forks),
  feature `file.identity`).
- **M8** Objects have KDM ids (strings), unique without coordination.
  Implementations generate UUID v7 ids, written in the compact form (C12),
  and accept any id when loading. Engines MAY keep efficient local ids and file-format
  ids, mapped to KDM ids when loading, and MUST NOT allocate new persistent
  ids from a document-local counter. A host MAY create an object under an id
  it chose (`[A-Za-z0-9][A-Za-z0-9:_-]{0,127}`, unique in the document);
  generated ids are UUID v7 in the compact form. An engine's own id that its tools show is a
  field of the object, never its KDM id, and its schema names that field as
  the type's tool id ([`KitObjectModel 1.0`](object-model.md) OM9).
- **M9** Every writable KDM state session has its own actor id, recorded with
  each change it writes. Two sessions MUST NOT share one, including two
  windows on one device.

## Transactions, origins, undo

- **M10** A transaction is all-or-nothing: if any operation fails, the
  transaction MUST change nothing, so the KDM state's version and exports are
  unchanged. Implementations stage a transaction's operations, validate
  them against the document plus the transaction's pending effects, and
  apply them only when the transaction succeeds; reads inside a transaction
  see its pending effects. Applying records what each operation's inverse
  needs, and an operation that still fails to apply takes back the ones
  applied before it, so no partial change is ever logged or exported. A
  transaction that succeeds is one change, numbered one after the KDM state's
  version (M14).
- **M10a** A tree node created in a transaction is identified by a handle
  that resolves when the transaction commits; a handle from a failed
  transaction is not found.
- **M10b** A tree names each object with at most one node, and the node is
  the object's id: creating a node for an object the tree already holds is
  refused (`invalid-value`). Deleting an object takes its node out of every
  tree holding it, and is refused while its node has children naming live
  objects ([`KitObjectModel`](object-model.md) OM2a).
- **M11** Every transaction carries an origin `{ kind, principal, label }`,
  `kind` one of `person`, `agent`, `extension`, `import`, `system`. Servers
  and hosts MUST NOT use it for authorization. The origin is recorded with
  each change (M5a); reading history back across sessions is not specified.
- **M12** Undo takes back the KDM state's own last step of a scope (M12a) by
  applying its inverse operations to the current state as a new change;
  later changes of other scopes and imported changes, including later
  changes to the same object, MUST survive. The inverses are carried over
  the changes logged since the step: text and list positions move with what
  was inserted or deleted before them, and a deleted range drops what is
  gone. A register, a map key or a character's mark that someone else wrote
  since keeps that value, and an operation whose object is gone is skipped. Undo and redo report the
  objects they change like any other change. Undo groups make several
  transactions one undo step. A step whose changes come to nothing (Enter,
  then Backspace, in one group; a value written and written back) is no
  step to undo: undo and redo pass over it and take back the step before it
  in the same call, as they pass over a step whose changes others took
  back. Until an undo passes over it, `can_undo` still counts it; an undo
  that finds nothing to take back changes nothing and answers false. A
  scope keeps at most 100 steps, or as many as the kit sets when it opens the
  document (`KdmState::set_undo_limit`). Transactions with origin `system`
  (migrations) or `import` (a file changed elsewhere, written over the
  document) are not undo steps: undo skips them like imported changes, and
  they survive the undo of earlier transactions.
- **M12a** *(1.1) Undo scopes.* A KDM state keeps one undo history per **undo
  scope**, and every transaction that is an undo step joins exactly one:

  | Origin `kind` | Scope |
  | --- | --- |
  | `person`, `extension` | `person`: the person at this KDM state, and the scripts and extensions they run |
  | `agent` | `agent`: the agents working for that person on this KDM state (`ai/run`, agent tools) |
  | `import`, `system` | none (not undo steps, M12) |

  A draft merge (`merge_changes`, KitAgent A14) is the exception: it is
  labelled `agent` but is the person's step, so the person's Undo takes the
  whole merge back. Undo and redo in one scope treat every other scope's
  transactions as M12 treats imported changes: they survive, including
  later writes to the same register, and an undo of an agent's step keeps
  the person's later typing. Undo groups (M12) span both scopes, so the
  steps of one agent run made inside a group undo as one agent step.
  A change of no scope leaves every scope's undo and redo steps as they are.
  A kit MUST NOT count one as the person's: after a host's change (`system`)
  the person's Undo takes back the person's own last step.
- **M12b** *(1.1) Undo groups across imported changes.* A person's undo
  group stays one undo step when imported changes arrive while it is open,
  also when they touch what the group changed: one Undo takes back all of
  the group's transactions and keeps those changes, and one Redo puts the
  group back. Two groups stay two steps, and each scope's steps stay in that
  scope (M12a) ([undo across remote edits](../undo-across-remote-edits.md)).

  `undo()`, `redo()`, `can_undo()`, and `can_redo()` (`undo()`, `redo()`,
  `canUndo()`, `canRedo()` on an engine) work in the `person` scope;
  `undo_in(scope)`, `redo_in(scope)`, `can_undo_in(scope)`, and
  `can_redo_in(scope)` name the scope. An engine's `edit.undo` and `edit.redo` work in the scope of the
  origin they run as (a step of `ai/run` runs as `agent`), or in the scope
  their optional `scope` parameter names (`"person"` or `"agent"`), so a
  person's editor can offer "Undo the agent's last change" without the
  agent's Undo ever taking back the person's work. Hosts and kits SHOULD
  offer the person that action wherever they show agent edits (KitAgent A9).

  Several people never share a KDM state session (M9), so the `person` scope is
  per person.
- **M13** An editor bound to a KDM field MUST apply every change to that
  field except the ones it published itself: imported changes, undo, and an
  agent on the same KDM state all reach the editor.

## Exchange

- **M14** A KDM state's version is `(lineage, seq)`: a random UUID naming its
  line of changes and the number of that line's changes its state holds.
  `Version::encode()` is 24 bytes (the lineage, then `seq` as 8 bytes
  big-endian) or, for the empty version, none; equal versions are equal
  bytes. A new lineage starts with `create`, with loading content (M16b) and
  with `copy_as_new_document` (M7a); loading a snapshot and forking continue
  one. A KDM state exports what a KDM state at `since` lacks
  (`export_changes(since)`): the changes after `since`, in order, when
  `since` is on its lineage and its change log holds it, else a snapshot
  (M16). It imports changes in order (`import_changes`): changes it already
  has are skipped, so importing twice is harmless; the first new one MUST
  follow its version, and changes that do not, changes of another lineage,
  and changes whose operations' preconditions do not hold are refused
  (`KdmError::Stale`, reason `stale`) without changing anything. A snapshot
  imports when it is on the KDM state's lineage and not behind it, or into a
  KDM state that has applied nothing; it replaces the state. Each import
  reports which objects it changed. The change log holds at most 10,000
  changes or 64 MB and drops its oldest beyond either; a version older than
  it is answered with a snapshot, or with `history-missing` by `fork_at` and
  `changes_since`.
- **M15** Every KDM state that has the same state **and the same schema** has
  the same canonical state: the document as JSON with keys sorted
  (`state_json`). The canonical state follows the reader's schema:
  undeclared fields are omitted, and objects of undeclared types show only
  `$type`. `@kition/sdk/kdm` reads the same canonical state from a snapshot and
  the changes after it.
- **M16** A snapshot (`snapshot`) is the document's content (M16b) with its
  version: for the host's store, drafts, a page's mirror and new KDM states.
  `load` opens what a host stored: a snapshot, or content.
- **M16b** A person's file holds no history. A kit whose file embeds its
  model MUST write `content_snapshot()` into the file (`content.json`, data
  model, "Content encoding" below), and MUST NOT write `snapshot()` there. The content
  holds the state alone: no version, lineage, actor, origin or time, so a
  document saved again unchanged is the same bytes, and two people who save
  the same state write the same bytes. It loads as the same document (same
  `docId` and object ids) on a new lineage. A kit MUST read a file's content
  with `load_content`, which refuses a snapshot (`KdmError::HostSnapshot`), and
  answer that file as damaged.
- **M17** Changes and snapshots name their document (`docId`). A KDM state
  MUST refuse another document's (`KdmError::WrongDocument`), so two
  documents can never be mixed by mistake.
- **M18** Text positions are local coordinates of each implementation:
  Unicode scalar values in Rust, UTF-16 code units in TypeScript (the units
  of CodeMirror and the DOM). A position inside a character is out of range.
  A change's text operations count Unicode scalar values; `@kition/sdk/kdm`
  converts where it answers UTF-16.
- **M19** Marks: a transaction sets a declared mark over a range of a text
  field (`text_mark(id, field, start, end, key, value)`) or removes it
  (`text_unmark(id, field, start, end, key)`), positions per M18 and checked
  against the text including the transaction's earlier edits; an empty range
  changes nothing. Each mark key has one value per character, and a later
  mark of a key replaces the earlier one over its range. Text inserted takes
  a key from its neighbours: from the run before it when the key's `expand`
  is `after` or `both`, from the run after it when it is `before` or `both`,
  and inside a run whose neighbours hold the same value of the key. A key the
  field does not declare is refused, and so is a `null` value (remove a mark
  with `text_unmark`); values are plain JSON (M4b) and read in canonical
  form. A text field that declares marks reads in the canonical state (M15)
  as its runs, `[{ "insert": "...", "attributes": { key: value } }]`: in
  text order, no run empty, adjacent runs with different marks,
  `attributes` omitted for an unmarked run and holding only the reader's
  declared keys; an empty text is `[]`. A text field without marks reads as
  a string. `text_delta(id, field)` (`textDelta`) answers the same runs;
  `text` answers the plain string. Bridges write a field's new form as a
  difference (`kition_kit::session::write_text`, `write_marks`,
  `write_rich_text`), not a replacement, so undo takes back only what
  changed.
- **M20** Minimum schema version: a document's minimum schema version is the
  version it was created with, raised by migrations that rewrite it into a
  form older readers would misread. A `system` transaction raises it
  (`Tx::raise_schema_version(version)`), in the transaction that rewrites
  the document, to at most the transaction's own schema version; a raise in
  any other transaction is refused, so a raise is never an undo step. The
  minimum is monotonic: a raise to the current or a lower version changes
  nothing. It is `meta.schemaVersion` in the canonical state and
  `schemaVersion` in the content (`min_schema_version()`,
  `minSchemaVersion()`). A KDM state whose schema is older than the minimum
  MUST refuse to load the document and to import changes that raise it there
  (`KdmError::NewerSchema`, reason `newer-schema`): a refused import
  changes nothing; the host keeps the document read-only as it last read it
  and asks for an update (M5a).

- **M21** Coordinated objects: some edits make no sense for two people at
  once (two people repainting one layer's pixels, two full rewrites of a PDF,
  two constraint solves). A kit takes a **lease** on such an object's scope
  before editing it (a KDM object id, a name of its own such as
  `layer:<objectId>`, or `*` for the whole document), through its host (Kit
  UI protocol section 7b); it does not start the edit while another session
  holds the scope, and releases the lease when the edit ends. An agent's
  edits on the live document (`ai/run` steps) take the leases the person's
  would. A kit lists the scopes it leases in `kit.json`
  `collaboration.leases` (patterns such as `layer:{objectId}`, or `*`), so a
  host can tell which of its edits coordinate.
- **M23** Comments: people discuss a document in **comment threads** kept
  beside its content. A thread is an object of the reserved type
  `CommentThread` (`anchor`, `resolved`, `comments`), each of its comments an
  object of the reserved type `Comment` (`author`, `name`, `body`, `created`;
  `name` and `created` optional: a comment whose time is not known, such as
  one a file gives without a date, leaves `created` out and never holds `""`),
  declared as `kition_kdm::comment::COMMENT_THREAD_TYPE_JSON` and
  `COMMENT_TYPE_JSON` (`@kition/sdk/kdm`: `COMMENT_THREAD_TYPE_DEF`,
  `COMMENT_TYPE_DEF`), or with the thread's `anchor` described as the
  shared type `kdm.CommentAnchor` (M31) as
  `COMMENT_THREAD_TYPE_DESCRIBED_JSON` (`COMMENT_THREAD_TYPE_DESCRIBED_DEF`),
  which stores the same values; a kit MAY add optional register fields to either
  (initials a file format keeps). A kit that keeps mentions adds the optional
  field `mentions` to `Comment` as `COMMENT_MENTIONS_FIELD_JSON`
  (`COMMENT_MENTIONS_DEF`), typed as the shared type `kdm.CommentMentions`: the
  people the comment's text mentions, `[{ person, name, start, length }]`, the
  person's id as the host names people (`people.mention`), the name shown when
  the comment was written, and the `@Name` it covers in `body` from `start`
  for `length` (at least 1), in UTF-16 code units; the body holds the text and
  a mention only points into it, inside the body, between characters and over
  no other mention (`kition_kdm::comment::set_mentions` refuses any other). `anchor` is the comment anchor of
  [`KitCommon 1.0`](common.md) CM-C3, one structure in every kit and in the
  host (Kit UI protocol section 7k): `{ ids?, field?, range?, point?, area?,
  page?, quote?, label?, time?, node? }`, the commented objects by id, the `field` of the first
  when the anchor is inside one, a `range` (`{start, end}`, character offsets
  in a `text` field when the thread was made, or cells), a `point` (`{x, y}`
  in document units, relative to the object or the page), the `page` (page,
  slide, sheet or artboard id), the `quote` the range held then and a short
  `label` of the place, and where a kit has them an `area` (`{x, y, width,
  height}` in the units of `point`), a `time` (`kdm.Tick`) and a `node` (a node
  of the kit's own tree by its number); it names `ids`, a `page`, or both, and holds no keys
  of a kit's own (`kition_kdm::comment::CommentAnchor`, `@kition/sdk/kdm`'s
  `CommentAnchor`). `author` is the principal id of the writer (for comments imported
  from a file, the file's author name), `name` their display name, `created`
  ISO 8601 UTC, and `body` text. Comments MUST NOT be stored in the content
  (no comment marks or fields on content objects), and content MUST NOT
  reference a comment: a change that touches only `CommentThread` and
  `Comment` objects is then a comment, which is all a commenter may make. An
  undo or a redo takes back or repeats its own comment and MUST NOT take
  another writer's with it: a thread somebody else wrote in since stays, with
  what they wrote ([undo across later
  changes](../undo-across-remote-edits.md)). A thread is gone with its last
  comment, and no reader lists one that holds none; while others edit, the
  deletion of that comment leaves the thread to a reply that was agreed first,
  and the deletion of the whole thread does not. A kit whose file format keeps comments maps them onto these objects
  on import and back on export. An editor shows the threads others wrote as
  read-only history (a person may still add their own). `kition_kdm::comment`
  (`add_thread`, `reply`, `set_resolved`, `delete_comment`, `threads`
  and `set_mentions`) implements it, and `@kition/sdk/kdm`'s `commentThreads` reads the threads with their mentions; `@kition/base/editor`'s `useComments` (with Tessera's
  `CommentsPanel`, `CommentThread` and `CommentMarker`) and `useCommentAnchors`
  show threads in an editor. A kit whose engine writes
  comments through commands lists them in `kit.json` as
  `collaboration.comments.commands` (K13), such as `comment.add`,
  `comment.reply`, `comment.resolve`, and `comment.delete`; its editor passes
  the same list to `@kition/base/editor` (`KitModuleManifest.commentCommands`). A
  commenter's document opens read-only with `document.comments.canComment`
  (Kit UI protocol section 3): the editor refuses every edit as for a viewer
  (UI-K7) except these commands, and each of them runs under a backstop that
  reads the change it made: when it touches anything but `CommentThread` and `Comment` objects
  and the objects and fields the kit declares its comments are made of
  (`collaboration.comments.objects`, K13: a PDF comment is an annotation on
  its page), it is undone and refused (`read-only`). Undo and Redo take back and bring back the
  commenter's own comment changes: only as many steps as their comment
  commands made in the session, each under the same backstop (an Undo that
  would reach anything else is refused and taken back). Save and the file
  commands stay refused: the file is not theirs to save. An editor hides from a
  commenter the commands it refuses them, rather than showing them disabled,
  and keeps offering the comment commands, Undo, and Redo.
  `@kition/sdk/kdm`'s `ChangeAudit` and `touchesOnlyComments` read a change that
  way (`touchesOnlyComments(touched, objects)`, with the declared objects).
  A commenter's comments live in the KDM state and the file is not saved: the
  editor writes the KDM state alone after a comment command changed it
  (Kit UI protocol section 7), so the next opening shows them.
- **M24** *(proposed)* Lossless round trip: content of an imported file that
  the kit's schema does not model (an unknown shape, a package part, an
  extension element) MUST be kept as **opaque objects**, with the
  relationships that tie it to the rest of the file, and written back
  unchanged by export when the content it depends on is unchanged. Opaque
  objects are read-only through the object model (OM8) and are never
  counted as editable content. The round trip test (import, export,
  re-import of the kit's fixture corpus) includes fixtures with such
  content and requires it to survive.

## Content encoding

What a kit writes into a person's file is `content.json`: the document's state in one deterministic
JSON encoding (plan 2026-11-24, plain model, section 2). It is the one part of the KDM that cannot
change after the first public release, so every rule below is a test
(`crates/kition-kdm/tests/content.rs`, through `KdmState::load`, `KdmState::content_snapshot` and
`KdmState::snapshot`) and the canonical fixtures under `crates/kition-kdm/tests/fixtures/content/`
are its bytes: each fixture loads and saves to itself. Only Rust writes it, with one writer
(`KdmState::content_snapshot`, `KdmState::snapshot`) and one reader, entered by
`KdmState::load_content` for a file's content and by `KdmState::load` for a stored state; other
implementations read it.

```text
{"kdm":1,"kit":"kit.board","docId":"0193a5c4-0000-7000-8000-000000000001","schemaVersion":1,"objects":{
"02ySyoOnP98hlh7rXjzBar":{"$type":"Board","outline":[[0,"02ySyoOnP98hlh7rXjzBb8"]],"pages":["02ySyoOnP98hlh7rXjzBb8"],"title":"Q4"},
"02ySyoOnP98hlh7rXjzBb8":{"$type":"Page","body":[{"insert":"Ship "},{"attributes":{"bold":true},"insert":"it"}],"name":"Page 1"}
}}
```

| # | Rule |
| --- | --- |
| C1 | UTF-8 without a byte order mark. Lines end with `\n`, the last line too. |
| C2 | The first line is the header: `kdm` (1), `kit`, `docId`, then, in a snapshot only, `version` as `{"lineage":"<uuid>","seq":<n>}` (with `"authorSchemaVersion":<n>` after `seq` when the KDM state knows the newest schema version a change was written under, rule M5a), then `schemaVersion` (the minimum schema version, rule M20), then `"objects":{`, in this order. |
| C3 | Then one line per object, `"<id>":{...}`, with a `,` after each but the last, ids in ascending order of their UTF-8 bytes; then the line `}}`. A document without objects is the header and `}}`. There is no other whitespace. |
| C4 | Inside an object, at every depth, keys are in ascending order of their UTF-8 bytes (not UTF-16 code units: U+FF5A sorts before U+1F600). `$type` holds the object's type. |
| C5 | A field holding `null`, an empty text, an empty list, an empty map or an empty tree is left out; reading, a field left out is empty (`null` for a register). A register holding `""`, `[]`, `{}`, `0` or `false` is written. A map holds no `null`: setting a key to `null` deletes it, so one state has one encoding. |
| C6 | A number that is whole and within ±2^53 is an integer (`-0` is `0`, `5.0` is `5`). An integer beyond ±2^53 is refused. Any other number is written in its shortest round-trip digits (the fewest decimal digits that read back as the same double), laid out by where its decimal point falls, with `p` such that the value is `0.<digits> × 10^p` and `n` digits: when `0 <= p - n` and `p <= 16`, the digits, `p - n` zeros and `.0` (`9007199254740994.0`); else when `0 < p <= 16`, the digits with a decimal point after the `p`-th (`123456789.125`); else when `-5 < p <= 0`, `0.`, `-p` zeros and the digits (`0.1`, `0.0001`, `0.00001`; `1e-6` is past it); else the first digit, `.` and the rest when there is a rest, `e` and `p - 1` without `+` (`1e21`, `1e16`, `1.5e-7`, `5e-324`, `1.7976931348623157e308`). The layout is the KDM's own, not a JSON library's (whose output may change between its versions). |
| C7 | In strings only `"`, `\` and U+0000 to U+001F are escaped: `\b`, `\f`, `\n`, `\r`, `\t`, the others `\u00xx` in lower case. Every other character is written as itself (`/`, U+007F, U+2028, characters outside the BMP). |
| C8 | Each field's form depends on the state alone, never on the schema that writes it. A text is a string when no run carries a mark, else its runs, `[{"attributes":{...},"insert":"..."}]`, `attributes` left out of a run without marks, adjacent runs with different marks, no empty run (rule M19); a mark value `false` is a mark. A list is an array of object ids; a map is an object; a blob is its asset reference (`KitModel` M30); its bytes are the host's. |
| C8a | A tree is flat: an array of `[depth,"<id>"]` pairs, its nodes in pre-order (each parent before its children, siblings in order), roots at depth 0; a pair's depth is at most the depth of the pair before it plus one (the first pair's is 0). A node's parent is the nearest pair before it one level up. Writing, reading and checking a tree use no recursion, so a tree may be of any depth. |
| C9 | Fields the reader's schema does not declare (an object written under another schema version) are kept as they are, and so are objects of types it does not declare. A schema that gains a field, or marks on a text field, writes an older document's bytes unchanged. A declared field's value is kept too when the schema does not allow it, and is told as a diagnostic (M31a). |
| C10 | The content holds no version, lineage, actor, origin or time. A **snapshot** (the host's stored state, a draft's base, a new KDM state) is the same encoding with its `version` (C2); a file never holds one, and `KdmState::load_content`, which reads a file's content, refuses one (`KdmError::HostSnapshot`). |
| C11 | A key is written at most once in each JSON object at any depth (object ids, field names, map keys, keys inside `json` values, mark keys, header keys); a reader refuses bytes that repeat one, after decoding escapes (`"a"` and `"\u0061"` are the same key), and never keeps the first or the last. |
| C12 | `docId` and `lineage` are UUIDs in lowercase hyphenated form. An object id is a non-empty string. A generated one is the 128-bit value of a UUID v7 (or, for an object named by content it was read from, of a name-based UUID v8 of that content) in base 62 (digits `0-9`, `A-Z`, `a-z`, in ASCII order), most significant first, left-padded with `0` to exactly 22 characters, so ids compare by their bytes as their values do. An object id in any other form is one a host chose (a UUID among them: no generated id is one). An object id that reads as a UUID (in any form a UUID parser accepts) is written in lowercase hyphenated form, and so are the ids a list, a tree, a `ref` field or a map of ids names. The `docId` and `lineage` keep the hyphenated form, which reads the same where case is ignored (two base-62 ids differing only in case would not). Hosts name a document's data folder after the host's `fileId` (document-data D17), never after the `docId`. |
| C13 | In a file's content, the writer leaves out a list item or a tree node naming no object of the document (a deleted object's list entries stay in the store until the kit removes them), a tree node with its subtree, as reads skip it; a list or tree left with nothing is left out (C5). A file therefore never names a missing object, and a reader refuses a file whose list or tree names one. A snapshot (C10) holds the state exactly, such entries included, so a KDM state loaded from it at its version holds the same state as the one that wrote it and takes the same later changes. |
| C14 | Arrays and objects nest at most 127 deep, the outer object counted as 1, so a field's value nests at most 124 deep. The writer refuses a value nested deeper (a reader with a recursion limit of 128 reads every file). |
| C15 | Reading tolerates exactly these departures from the canonical form, and a save writes the canonical form: JSON whitespace between tokens (`\r`, `\t`, spaces, newlines); keys in any order; any valid JSON string escape (`\/`, `\u0041`, a surrogate pair); a number in any JSON form (`5.0`, `1E2`, `-0`, `1.50`), read as the double it denotes; a missing final newline; runs that are empty, adjacent runs with equal marks (merged), `"attributes":{}` and a mark whose value is `null` (dropped), and runs none of which carries a mark (a string); a container field written empty (`""`, `[]`, `{}`), read as left out. |
| C16 | Reading refuses (`KdmError::Encoding`, nothing loaded) everything else, among it: a byte order mark (C1); a repeated key (C11); a UUID not in lowercase hyphenated form (C12); an unknown key in the header, in `version` or in a run, and a tree pair that is not exactly `[depth, "<id>"]`; a value of the wrong shape (a header value of another type, an object that is not a JSON object or has no string `$type`, a list that is not an array of strings, a map that is not an object, a text that is neither a string nor runs, a run without a string `insert` or with `attributes` that are not an object); a field or a map entry holding `null` (C5); a tree pair whose depth is more than one below the pair before it, or an object named twice in one tree (C8a); a list or tree naming no object of the file (C13); nesting beyond C14; and an integer beyond ±2^53 (C6). A `kdm` other than 1 is refused as a schema error. |

What follows: a document saved again unchanged is the same bytes (the content depends on the state
alone), and two people who save the same state write the same bytes. A container's DEFLATE output
depends on the compressor, so byte equality of a zipped file holds for one kit build; across builds
the `content.json` inside is the same.

## Files

A kit whose own format embeds its model writes a **Kition document file**: a
ZIP with these entries, in this order.

| Entry | Compression | Content |
| --- | --- | --- |
| `mimetype` | Stored, first entry, no extra field | The ASCII bytes of the format's media type, `application/vnd.kition.<name>+zip` |
| `meta.json` | DEFLATE | The file's description (M26) |
| `content.json` | DEFLATE, level 6 | The document's content in the content encoding (M16b, "Content encoding") |

- **M25** A Kition document file MUST have exactly this layout. The media
  type is the one the kit declares for the format in `kit.json`. Any other
  entry with a safe name (M27) is kept byte for byte and written back after
  `content.json`, in the order it was read; a kit MUST NOT give meaning to an
  entry this set does not define without declaring it in its own format
  page. Every entry carries the ZIP's fixed date (1980-01-01). The file holds
  no asset bytes in place of a reference (M30), no history (M16b), no view
  state, no preview, no save time and no writer name: an unchanged document
  saved again is the same bytes. The one exception for asset bytes: a
  self-contained file (written where no host keeps attachments, such as a
  headless run or a fixture) may carry a copy of the bytes as top-level
  `assets/<sha256>` entries beside the references, and such a copy counts
  only while its bytes hash to its name (attachment standard K3).
- **M26** `meta.json` is one JSON object, written with two-space
  indentation, with exactly these members in this order: `format` (the
  format's name, such as `kition.slide`), `formatVersion` (the container
  version, `1`), `kit` (the kit id, such as `kit.slide`), `kdm` (the KDM
  version), `schemaVersion` (the schema version of the kit that wrote the
  file) and `docId`. They are copies, so a host can recognise and index a
  file without loading an engine. A reader MUST refuse a file whose `docId`
  is not the one its content holds (`damaged`).
- **M27** A reader MUST refuse the file, opening nothing, when: the first
  entry is not a stored `mimetype` without an extra field holding the
  format's media type, or `meta.json` does not name the format (the kit's
  "not this format" error, such as `not-a-slide`); `meta.json` or
  `content.json` is missing; an entry name is empty, starts with `/`,
  holds `\`, a NUL, or `..` or `.` as a component, or has a drive letter
  (`C:`); two entries have one name; an entry is encrypted; the archive uses
  ZIP64; it has more than 100,000 entries; an entry is over 512 MiB or the
  archive over 2 GiB uncompressed; `meta.json` is deflated more than 100:1;
  an entry's size is not its header's; `meta.json` is not JSON or lacks a
  member (all `damaged`); `formatVersion` is newer than the reader's (the
  kit's "too new" error, `too-new`). A reader never opens part of a file. A
  kit names its two error codes in its format page; `damaged` is the same in
  every kit.

kition-sdk's `kition-container` crate reads and writes this file for a
format (`Format { media_type, name, kit, product, not_ours, too_new }`,
`Format::read`, `Format::write`, `Format::is_container`).

A self-contained file's assets are usually far larger than its content. One whose
content is in a packed format already (a PNG, a JPEG, an MP3, a movie: told by its
first bytes) is stored, every other one is deflated. A kit
that writes such files saves with `Format::write_over`, which is given what
the last save wrote while the document is open (`Written`): an asset in it with
the same content is copied as it is packed there, and only another one is
compressed. The contents are compared, not the names and checksums alone. The kit
moves the file out with `Written::take_bytes` and says how many bytes of such
assets it can keep in memory for the next save. The file is the one
`Format::write` writes. Nothing is copied from a file that was read, since it
does not say how its entries were packed: the first save after an open
compresses every asset that is not stored.

A copy sent to someone else is a **package**: the document file with the
assets it references (the asset standard's package). It is not part of this
set.

A kit that keeps an interchange format (`.docx`, `.pptx`, `.xlsx`, `.psd`,
`.dxf`, `.pdf`) or a text format (`.md`, `.html`) writes that format
instead; M25 to M27 do not apply to those files.
