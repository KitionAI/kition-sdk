---
layer: architecture
summary: The Kit Data Model explained: one table of objects, the schema, transactions with an origin, undo per author, drafts, the file and what is kept beside it.
read-when: You need how a kit's document is stored and changed (objects, transactions, undo, drafts) before you build on its data or its history.
deeper: document-data.md, kca.md
---

# KDM: how a document is stored

This page explains the Kit Data Model (KDM), the bottom of Kition's three layers: the one data
model every Kition kit stores its documents in. It covers how a document is organized as objects,
how every change becomes a transaction with an author, how undo and drafts work on those changes,
what is written to the person's file and what the host keeps beside it, how it sits under
[KHP](khp.md) and [KCA](kca.md), and why each part is built the way it is.

![Kition's three layers: agents reach a kit through KHP, people and programs through Kition's host protocols; all of them use the kit's commands and objects (KCA), which the engine writes as transactions of the Kit Data Model (KDM), saved to the file and the host's store](images/three-layers.svg)

## Where it sits

Above the KDM, the [KCA](kca.md) is what an agent or a person changes: commands and objects. The
kit's engine runs a command and writes what it changed as one transaction of the KDM. Below it, the
KDM's state is saved into the person's file and into the host's store. An agent never writes a
file's bytes; neither does a person. A document changes only through the kit's commands and object
edits, which all become KDM transactions.

The KDM is part of Kition's kit platform, not of [KHP](khp.md): a KHP kit of another vendor needs
no data model. Its one implementation that writes is the Rust crate `kition-kdm` in kition-sdk;
`@kition/sdk/kdm` reads its snapshots and follows its changes in TypeScript. The full rules are in
the [data model introduction](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-model.md) and the
[data architecture](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-architecture.md).

## One table of objects

A Kition document is **one table of objects**: every object has an id, a type and fields; objects
refer to each other by id, and objects do not nest. Every kit uses the same table, the same
encoding and the same value rules; what a kit defines itself is its schema, which object types it
has and which fields each type holds.

| Field kind | Holds | Used for |
| --- | --- | --- |
| `string`, `number`, `integer`, `boolean`, `enum`, `json` | one plain JSON value, replaced whole | a shape's frame, a cell's style |
| `blob` | an attachment reference, `{ "asset": "kition-asset:<sha256>", "mime", ... }` | pictures, video, fonts |
| `ref` | the id of another object | a slide's layout, links between records |
| `text` | Unicode text with the marks its field declares | a paragraph, a text box, cell text |
| `list` | object ids in order | slides, layers, tracks |
| `map` | string keys to JSON values | styles by name, a shape's look |
| `tree` | object ids in order under parents | groups, outlines, layout items |

**Ids.** The KDM gives every object an id (a UUID v7), so creating an object needs no coordination
and two documents never share an id by accident; an object a reader names by content it read (a
comment thread by its id in the file) gets a UUID v8 derived from that content, the same on every
read. It writes the id in 22 base-62 digits
(`02ySyoOnP98hlh7rXjzBar`), which sort as the ids were created. Treat an id as opaque text:
compare it exactly (base 62 tells `a` from `A`), and do not parse it or check its length. A KDM state also carries an internal id, the
`docId` (a lowercase hyphenated UUID), which only tells which document a change belongs to: a
change made in another document's KDM state is refused. It is not the file's identity: the host
gives that (its `fileId`, kept when the file is renamed or moved, new for a copy), keeps the
document's data under it, and never keys data or links by the `docId`. A kit whose tools name objects by its own short ids (`slide:3`) stores them in a
read-only field its schema names, so an agent sees one id space.

## The schema

Each kit ships `model/schema.json` in its package. It names the root type, every object type, and
each field's kind, the type it refers to and the marks of its text. A shortened example from the
[data model introduction](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-model.md#4-schema):

```json
{
  "kdm": 1,
  "kit": "kit.slide",
  "schemaVersion": 3,
  "root": "Slides",
  "types": {
    "Slides": { "fields": {
      "slides":  { "kind": "list", "of": "Slide" },
      "masters": { "kind": "map" }
    }},
    "Slide": { "fields": {
      "layout": { "kind": "ref", "of": "Layout" },
      "shapes": { "kind": "tree", "of": "Shape" },
      "notes":  { "kind": "text", "marks": { "bold": { "expand": "after" } } }
    }}
  }
}
```

The schema is the single source of the object model: `describe` answers it to agents, the
`@kition/sdk/script` types are generated from it, every write is validated against it, and the
kit's conformance test asserts that it describes every value the kit stores. Values that have the
same meaning in several kits use shared types defined once in kition-sdk: `kdm.Color`, `kdm.Tick`
(a time), `kdm.AssetRef`, `kdm.Link`, `kdm.CommentAnchor`, and for Doc, Sheet and Slide `office.Fill`,
`office.Frame`, `office.TextBody` and the others ([shared types](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/shared-types.md)).

## Every change is a transaction

Typing, dragging, a menu, a script, an import and an agent all go through the same path: a command
or an object edit makes one **transaction**. The transaction checks each operation against the
document first and applies only when all of them pass; if one fails to apply, the ones already
applied are taken back, so a failed transaction leaves the document as it was.

An applied transaction becomes one **change**: its number, the session that wrote it, its
**origin** (`person`, `agent`, `extension`, `import` or `system`, with who), and its operations,
each addressed by object id and holding what its inverse needs. A change from the
[data model introduction](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-model.md#62-changes), with one operation and the id
shortened: a person deleted the first five characters of a text, and `was` keeps them, with their
marks, for undo.

```json
{"seq":42,"actor":"7f3a09c1e2b4d5a6","origin":["person","user:ann",null,1],
 "ops":[
  {"op":"textDelete","id":"02ySyoOnP98hlh7rXjzBc3","field":"text","index":0,"count":5,"was":[{"insert":"Ship "}]}
 ]}
```

A change travels between the KDM states of one session (the engine's, a page's mirror, a draft's); it is
never written into the file.

Changes apply in one order. A document's version is `(lineage, seq)`: which line of changes it is
on and how many of them it holds. A KDM state takes a change only when it follows its version;
anything else is refused (`stale`), never placed by a guess. From the changes the SDK answers what
a write changed (the receipts of [agent.md](agent.md#what-a-write-changed)) and what others changed
since an agent last read.

## Undo per author

Undo has a scope per author: a person's undo takes back the person's own last step, never an
agent's, and an agent's undo never takes back the person's typing. Undo does not restore a saved
state: it applies the step's inverse operations as a new change, carried over everything changed
since, so later work by others stays. An agent's steps are labelled as the agent's and can be
undone by the person who started it.

## Drafts

A **draft** is a fork of the document's KDM state: the same state and version, its own changes.
An agent edits and checks a draft; the person compares it with the document and merges or discards
it. A merge applies the draft's changes as one change and one undo step of the person, and keeps
what the person changed meanwhile. It is refused, naming each collision, only when both sides
changed the same thing: one plain field or map key to different values, the same text, one list
item or tree node, or an object one side deleted and the other changed. A refused merge changes nothing.

## What goes into the file

The file is the document. A kit reads and writes three kinds of file:

| Kind | Examples | What is in the file |
| --- | --- | --- |
| Kition format | `.kslide`, `.kdoc`, `.ksheet`, `.kboard` | a ZIP with `mimetype`, `meta.json` and `content.json`, the object table itself |
| Interchange format | `.docx`, `.xlsx`, `.pptx`, `.psd`, `.dxf`, `.pdf` | the format's own content, written from the model on each save; what the model does not hold is kept and written back |
| Text format | `.md`, `.html` | the text; the objects are a view of it |

`content.json` is the table in one canonical JSON encoding, one object per line in id order. A
shortened example from the [data architecture](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-architecture.md#4-the-content-encoding):

```text
{"kdm":1,"kit":"kit.slide","docId":"0193a5c4-0000-7000-8000-000000000001","schemaVersion":1,"objects":{
"02ySyoOnP98hlh7rXjzBar":{"$type":"Slide","shapes":["02ySyoOnP98hlh7rXjzBb8"]},
"02ySyoOnP98hlh7rXjzBb8":{"$type":"Paragraph","text":[{"insert":"Ship "},{"attributes":{"bold":true},"insert":"it"}]}
}}
```

- **One state, one encoding.** Keys in byte order, empty fields left out, one way to write each
  number. A document saved again unchanged is the same bytes, whoever saves it.
- **Content only.** The file holds no history, no view state, no preview, no save time and no
  writer name, and no attachment bytes: pictures and fonts are references by SHA-256.
- **Nothing is dropped.** Fields and types a reader does not know are kept as they are; content an
  import does not recognise is kept as read-only objects and written back unchanged.
- **Standard formats stay standard.** Kition writes nothing into a format that has no place for it:
  a `.md`, `.html` or `.dxf` file keeps only what its format says.

## What the host keeps beside the file

What the file does not hold is the document's data. The host keeps it by the id it gives the file,
the `fileId` (not the `docId`, which stays inside the content), one part per kind of data. Kition
Desktop, `kition gateway` and headless keep it in the workspace's `.kition/data/<fileId>/`, by the
id the workspace's index (`.kition/data/index.json`) gives the file; a file renamed or moved
outside Kition gets its id back by its content
([document data](document-data.md#the-files-identity-is-yours-fileid)). Kition Desktop keeps the bytes of attachments in the workspace's
`.kition/objects/`, shared by its documents. An embedding page keeps the document's data through
its `storage` provider, by its own `file.id` ([embed.md](embed.md)).

| Part | What it is |
| --- | --- |
| The KDM state | The model with its version, as the editor holds it, stored as an opaque snapshot (`state.bin`). It keeps object ids and comment threads across a reopen when the file's format holds no ids or no comments ([architecture](architecture.md#the-file-is-the-document)). A stored one that does not read (the host's read fails, or the snapshot does not open) is not written over in that session, and the person is told |
| The comments part | `comments.json` (`kition-comments/1`): the threads as `comment.list` reads them, with their mentions, committed with the KDM state in one write. For a format without comments it is the threads' home; otherwise a mirror of the file's comments |
| Drafts | An agent's drafts of the document, until a person merges or discards them: on a workspace in `drafts/`, in an embedding page in the open editor |
| Checkpoints | The document's history: states with a time, an origin and an optional label; restoring one is one change the person can undo. The workspace store keeps them for a host that records them; `kition gateway`, `kition mcp`, `kition serve` and the embed record none |
| Attachment bytes | Stored by SHA-256, referenced from the document as `kition-asset:<sha256>` |
| View state | Where the person was, zoom, open panels: per person, never in the file or the KDM state |

When the file changed outside the kit, the kit opens the stored KDM state and writes the file's
state over it as one `import` change, keyed by object id, so the document keeps its ids, and, for
a file whose format has no comments, its comment threads (a file with comments brings its own).
Each time it opens the file, the kit also brings the stored comments part into the document once,
whether or not the stored KDM state opened: for a `home` part the part's threads win, for a
`mirror` the file's do, and the part gives back only the user ids of authors and mentioned people
that the file cannot hold, on the comments the file has; a `mirror` part makes no thread.

## How the format evolves

The container and the content encoding do not change. A kit's schema may add types, fields and
marks: an older document reads a new field as empty and keeps its bytes, and an older kit keeps
what it does not know. Removing a field or changing a value's shape raises the document's minimum
schema version, so an older kit refuses to open the document instead of misreading it.

## Why it is built this way

### One table of objects for every kit

**Why.** Undo, drafts, receipts, history, comments and attachments are written once, in the KDM,
and every kit has them. A tool that reads one kit's document (a diff, a check, an agent's receipt)
reads them all.

### Objects refer by id instead of nesting

**Why.** A change names exactly the object and field it touched, so two edits of two objects never
touch each other's changes, and a change set, an undo or a merge works object by object. It is why
a shape's look is a map (fill and line are separate keys) rather than one JSON value.

### Ids made by the model, kept apart from the file format's

**Why.** An id made without coordination is unique everywhere, survives renames and moves, and
never depends on a position. A format that has no place for object ids (a `.md` file, the
paragraphs of a `.docx`) stays as its format says; the host's KDM state keeps the ids instead.

### A plain model, one writer, one order

**Why.** The SDK's editors have one writer per document, so changes can apply in the order they
were made and a change that does not follow is refused, never silently placed. The model then needs
no merge metadata: no id or timestamp per character, a change holds only what it did and its
inverse, and the file stays a plain file.

### Every change has an origin

**Why.** People and agents are both authors. With the origin on every change, an agent's work is
visible, attributed to the person who started it, and undone on its own without taking back the
person's.

### Undo applies inverses instead of restoring a state

**Why.** Restoring an earlier state would also take back what others did since. Applying the
inverse of one step, carried over later changes, takes back only that step.

### Drafts merge by fields, and refuse what collides

**Why.** A person who keeps working while an agent prepares a draft should not lose either side.
Merging field by field keeps both when they touched different things; when both changed the same
thing, the person decides instead of the model.

### The file holds content only, in one encoding

**Why.** A file is something people send, compare and keep in version control. Without history or
save times in it, the same content is the same bytes, and a diff shows only what changed. History
belongs to the host, where it can be kept, thinned and restored.

### What cannot be expressed is kept, not dropped

**Why.** A model never holds everything a foreign format can say. Keeping unknown content as
read-only objects, and unknown fields as they are, means opening and saving a file never loses
what the kit did not understand.

### The schema only grows

**Why.** The encoding is fixed and new fields read as empty, so files written today open in later
kits unchanged. A change that would make an older kit misread a document is refused by that kit
instead.
