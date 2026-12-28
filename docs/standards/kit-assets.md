---
layer: standard
summary: A kit's attachments: documents hold only kition-asset references, the host keeps the bytes, and a copy sent away is one package.
read-when: You add a way to insert, show or export a picture, video, sound or file in a kit, or write a host's attachment store or package code.
rules: R1-R5, H1-H3, P1-P5, K1-K5, I1-I5
checked-by: crates/kition-kdm/src/asset.rs; crates/kition-document-store/src/objects.rs; crates/kition-package/src/tests.rs; packages/kit-editor/src/assets.test.ts; packages/kit-editor/src/useKitSession.test.tsx; packages/kit-editor/src/templates.test.ts; crates/kition-headless/src/template_ready.rs; crates/kition-kits/src/template_store.rs; crates/kition-cli/tests/template.rs
deeper: document-data.md, ../platform/sets/model.md, ../platform/reference/ui-protocol.md#7k-host-services-and-comment-anchors-capabilities-serviceid-comment-anchors, ../sdk/document-data.md#sending-a-document-to-someone-else
---

# Kit attachments

An attachment is any binary a document refers to: a picture, a video, a sound, a PDF, an uploaded
file, a generated image. This standard binds every kit and every host. The principle: a document
holds only a reference; at home the bytes are in the host's store (unpacked), and a copy that
leaves is one file with them inside (packed). Where the store sits among a document's other data
is [document-data.md](document-data.md) (D4, D9).

## Rules

### References

| # | Rule | Checked by |
| --- | --- | --- |
| R1 | **An attachment is an immutable object named by the SHA-256 of its bytes**, 64 lower-case hexadecimal characters. | `crates/kition-kdm/src/asset.rs` |
| R2 | **A document holds `kition-asset:<sha256>`, never the bytes, a path or a web address** in its place. The stored value is the asset reference of `KitModel` M30; a text format writes the bare `kition-asset:<sha256>` in its own link syntax (`![name](kition-asset:<sha256>)` in Markdown). | `crates/kition-kdm/src/asset.rs` (reference shape); `crates/kition-kdm/src/schema.rs` and `crates/kition-kdm/src/conformance.rs` (blob values); review: each kit's saved-file tests |
| R3 | **Name, media type, size and pixel size belong to the reference**, stored with it (one picture may have two names in two places); the object itself is only its hash. | review of the kit's schema against `KitModel` M30; each kit's attachment tests (Board's `pictures.mjs`) |
| R4 | **One hash is one object.** A picture used many times is stored once per store. | `crates/kition-document-store/src/objects.rs` |
| R5 | **A kit builds and reads references only with the SDK's helpers**: `assetRef`, `assetHashOf` (`@kition/base/editor`), `ASSET_REF_PREFIX`, `ASSET_HASH` (`@kition/sdk/protocol`); in Rust `kition_kdm::asset`. | review of the kit's code for its own `kition-asset:` prefix or pattern |

A relative image path in Markdown written by another program is read as Markdown reads it; it is
not a Kition reference.

### The host's store and services

| # | Rule | Checked by |
| --- | --- | --- |
| H1 | **The host keeps the bytes; a kit never touches where.** A workspace host keeps them in `.kition/objects/sha256/<first two hex>/<hash>`, with `<hash>.json` holding `{ "mime", "size" }`, shared by the workspace. The host computes the hash itself, writes atomically, never writes an object it holds again, and counts an object as held only while its bytes hash to its name. The development host keeps them in the page's memory. | `crates/kition-document-store/src/objects.rs`; review of `packages/kit-dev-host/src/index.ts` for the development host |
| H2 | **The services are `asset.put`, `asset.get` and `file.sendCopy`** (Kit UI protocol section 7k), each offered as the capability `service:<id>`. `asset.put` needs edit rights; `asset.get` and `file.sendCopy` need none, since a reader must see the pictures; `asset.get`'s hash is exactly 64 lower-case hexadecimal characters (UI-V1, UI-V4). | `packages/kit-editor/src/assets.test.ts` (rights and the hash, through `serviceAllowed` and `parseServiceParams` of `packages/kit-ui-protocol/src/index.ts`) |
| H3 | **A kit calls `putAsset` (or `putAssetRef`), `getAsset` and `assetUrl` of `@kition/base/editor`**, never `host/service` for these directly. The SDK shares a read under way per host and hash, answers the files read last from memory (32 MiB a host, so a large file is read again and belongs to its caller alone), keeps one object URL per hash for the page, and asks again for a hash it did not find. | `packages/kit-editor/src/assets.test.ts` |

An embedding page offers the two asset services through `KitionEmbed.mount`'s `services`; its
`storage.blob` keeps the KDM state's blobs ([embed](../platform/reference/embed.md)).

### The package

| # | Rule | Checked by |
| --- | --- | --- |
| P1 | **A copy sent away is a `kition-package/2`** in the standard layout: a ZIP holding `kition.json` (`{ "format", "kit", "document": "document/<file name>" }`), `document/<file name>`, the `home` comments part `comments.json` when there is one, and `objects/sha256/<hash>` with `<hash>.json` (`{ "mime", "size" }`) for each attachment. The sender gives the objects the document refers to and no other; the SDK's `pack` writes what it is given. Media that is compressed already is stored, not deflated. | `crates/kition-package/src/tests.rs` (the layout `pack` writes); review of the host's Send a copy for the objects and parts it gives |
| P2 | **A package is known by its manifest, and it is a `kition-package/2`.** A file is a package only when it is a ZIP holding `kition.json`; a ZIP without `kition.json` is never unpacked, and one whose `kition.json` names any format other than `kition-package/2` is refused. The extension decides nothing; a package keeps the document's own extension (`report.ktable`, `plan.kboard`) so the receiver opens it with the right kit. | `crates/kition-package/src/tests.rs` |
| P3 | **The text layout.** A text document (Markdown, plain text, HTML) may leave as `<name>.zip` that any editor of its format reads once unzipped: the document at the top, each `kition-asset:<hash>` written as `assets/<hash>.<extension>`, the bytes in `assets/`, and a `kition.json` naming `"document": "<file name>"` and `"assets": "assets/"`. A reader takes it as a package and turns every such link back into `kition-asset:<hash>`. | `crates/kition-package/src/tests.rs` (reading the text layout); review of the host's Send a copy for writing it |
| P4 | **Receiving checks before it keeps.** An object is kept only when its bytes hash to its name, and one the store holds is skipped. When the comments part is read (its comments asked for), one that does not read refuses the whole package, since it may be the only copy; an instance with `comments: drop` does not read it. The document then opens as an unpacked document with a `fileId` of its own. | `crates/kition-package/src/tests.rs`; `crates/kition-kits/src/template_store.rs` (settling in a workspace); review of the receiving host for the new `fileId` |
| P5 | **A package never carries the KDM state.** The receiver rebuilds it from the document and the comments part. A `history/` folder is optional and never read by an instance. | `crates/kition-package/src/tests.rs` (the codec has no entry for it); review of the host's Send a copy |

Kition Desktop's Send a copy writes the text layout for a text document; `pack` and the editor's
"Save as template" write the standard layout for every document. An export to an interchange
format (`.docx`, `.html`, ...) is not a package: the attachments go in as that format holds media
(Note's HTML export writes each picture it can read as a `data:` address).

### What each kit does

| # | Rule | Checked by |
| --- | --- | --- |
| K1 | **Every attachment that enters goes through `putAsset`**: insert, paste, drop, a copy from a web page, a generated picture, an agent's command that brings bytes. The document then holds `kition-asset:<hash>`. For an agent's command in an open editor the kit gives `useKitSession` its `agentAttachments`, which calls `putAssetRef` for it. | `packages/kit-editor/src/useKitSession.test.tsx` (an agent's command that brings an attachment); review: each kit's attachment tests (Board's `pictures.mjs` and `editing.mjs`) |
| K2 | **Showing, previewing and exporting read bytes through `getAsset` or `assetUrl`**, in one resolver per kit. | review: each kit's attachment tests (Board's `pictures.mjs`) and the kit's resolver |
| K3 | **A kit's file holds no attachment bytes in place of a reference** (no table of blobs in the format). The one exception is a self-contained Kition container (a `.k*` file written where no host keeps attachments: a headless run, a fixture, a drawing opened from a package): it may carry a copy of the bytes as top-level `assets/<hash>` entries beside the references, and such a copy counts only while its bytes hash to its name. | `crates/kition-package/src/tests.rs` and `packages/kit-editor/src/templates.test.ts` (embedded objects); review against `KitModel` M25, M30 |
| K4 | **Without the host's asset services a kit refuses the insert and says why.** Inserting needs both `asset.put` and `asset.get`, so the reference can be read back; with `asset.put` alone `putAsset` keeps nothing and answers `null`. Reading needs only `asset.get`. A kit never falls back to writing the bytes into the document. A headless run, which has no host that keeps attachments, may insert into a self-contained Kition container, as K3 says: the bytes are the session's until the file is written with the reference and its `assets/<hash>` entry. | `packages/kit-editor/src/assets.test.ts` (no insert through `asset.put` alone); `packages/kit-editor/src/useKitSession.test.tsx` (an agent's command refused, with the reason); review: each kit's attachment tests (Board's `pictures.mjs` covers the missing store and its notice) |
| K5 | **A kit's tests cover attachments**: after an insert the document holds a reference and the host the bytes; the picture shows again from the host; without the services the insert is refused with the notice. | review: each kit's `docs/quality.md` and attachment tests |

### A new document from a template

| # | Rule | Checked by |
| --- | --- | --- |
| I1 | **List the hashes.** An instance scans the new document it made for every `kition-asset:<hash>`, with the same scan as packing (P1); the references' members (R3) stay as they are. | `crates/kition-package/src/tests.rs`; `packages/kit-editor/src/templates.test.ts`; `crates/kition-headless/src/template_ready.rs` (run by each kit's template tests) |
| I2 | **Skip what the store holds, copy the rest.** For each hash the new document's store does not hold and the file does not carry inside itself (K3), the bytes come from the template's side and are put; bytes that do not hash to their name are not written and count as missing. | `crates/kition-cli/tests/template.rs`; `crates/kition-kits/src/template_store.rs`; `packages/kit-editor/src/templates.test.ts` |
| I3 | **The new document refers to its own store's objects**: the reference strings do not change, and deleting or changing the template does not touch the new document. | `crates/kition-cli/tests/template.rs` (the new document's own bytes and objects); review of the host's object clean-up for keeping objects a document refers to |
| I4 | **A missing attachment does not fail the instance.** Hashes no side holds, and objects the store did not keep under their hash, are listed in the result's `assets.missing`, those put now in `assets.copied`, each as an asset reference; an object the store held already, or that the file carries inside itself, is in neither. The editor tells the person how many are missing, and a picture that does not resolve keeps its placeholder. | `crates/kition-package/src/tests.rs`; `packages/kit-editor/src/templates.test.ts`; review of `packages/kit-editor/src/useTemplates.tsx` for the notice |
| I5 | **The template does not change.** An instance only reads the template and its objects. | `crates/kition-kit-host/src/headless.rs` (template handles are read-only); review of other hosts |

Where the host's services hold no attachment store (the Kit Process Protocol), a kit writes an
instance that refers to attachments as a `kition-package/2` (when it carries objects or a comments
part; otherwise the document itself), and the host unpacks it into its own store; `kition template
new` in a workspace settles it into `.kition/objects/`. A headless instance may be given an extra
package (`assets`, `--assets`) whose objects supply the bytes of picture values passed in. "Save as
template" packs a document whose attachments it can read into a `kition-package/2`; a document
with none is saved as itself.

## Why

**R1-R5.** A reference by content hash is the same on every machine and in every store, so a
document moves between hosts without rewriting it, and a picture pasted ten times is kept once. A
path or a web address breaks when the file moves or the site changes; bytes inside the model make
every change and every checkpoint carry them again.

**H1-H3.** A kit runs in hosts that store files in different places. When the kit only asks its
host, the same kit works in all of them, and the host checks the hash itself instead of trusting
the page.

**P1-P5.** At home, sharing bytes across documents saves space; a file sent to someone else must
arrive whole. Keeping the document's own extension lets the receiver open it with the right kit,
and refusing other ZIPs keeps an ordinary archive from being unpacked by accident. Reading `/1`
is the one old-format reader kept on purpose: packages of that format were sent before `/2`.

**K1-K5.** A kit with two ways to keep pictures has two sets of bugs, and a fallback that writes
bytes into the file produces a document that no other host packs or moves correctly.

**I1-I5.** A new document that pointed at the template's objects would lose its pictures when the
template was edited or deleted; a missing picture is better reported than a document not made.

## Examples

A kit inserting a picture. Wrong: the bytes, or a path, in the document.

```json
{ "image": "data:image/png;base64,iVBORw0KGgo..." }
{ "image": "/pictures/logo.png" }
```

Right: the bytes in the host's store, the reference in the document.

```ts
import { putAssetRef } from '@kition/base/editor'

const image = await putAssetRef(host, bytes, 'image/png', 'logo.png')
if (image === null) throw new PicturesUnavailable(t('picturesUnavailable')) // K4: refuse, say why
await run('image.insert', { image }) // { asset: "kition-asset:9f86...", mime: "image/png", name: "logo.png", size: 48213 }
```

An agent's command that adds an attachment to a document open in an editor. The engine runs in a
worker and reaches no host, so the session keeps the bytes before the engine runs the command: the
kit says which bytes the command brings, and which params name them once they are kept.

```ts
const SESSION: KitSessionOptions = {
  agentAttachments: (command, params) =>
    command === 'attachment.add' && typeof params.data === 'string'
      ? {
          files: [{ bytes: base64ToBytes(params.data), mime: String(params.mime), name: String(params.name) }],
          // What the engine runs: the reference in place of the bytes.
          params: ([asset]) => ({ table: params.table, record: params.record, field: params.field, asset }),
        }
      : null,
}
```

`params` may answer a promise: a kit whose engine reads the file itself, as one that decodes sound,
hands the bytes to the `engine` it is given (the document's, or the draft's) before the command runs,
and a file the engine refuses fails the step with the engine's reason.

It runs so in an `ai/run`, a `model/batch` and a premise plan, on the document and on the agent's
draft. Without both services the step fails with the reason `unsupported` and says that the host
keeps no attachments (K4); nothing of it ran. A person's command and the host's own change are never
asked about: the kit's own interface calls `putAssetRef`.

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| K1 (Vector) | kition-vector `web/src/io/VectorFileIo.tsx`, `web/src/io/files.ts` | Places, drops and pastes pictures with `file.place` and `clipboard.importImage`, which pass the bytes to the engine; the engine keeps them as the drawing's image blobs. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-03 | References, the host's store and services, the package, what each kit does. |
| 2026-12-15 | The package carries the comments part (`kition-package/2`) and never the KDM state. |
| 2026-12-18 | Attachments of a new document from a template (I1-I5); both package formats are read. |
| 2026-12-20 | First version of this page. Ids H1-H3 and P1-P5 are new for rules the source stated without ids. |
| 2026-12-20 | The SDK editor's `getAsset` and `assetUrl` need only `asset.get`; the H2 departure is gone. |
| 2026-12-20 | K4: inserting needs `asset.put` and `asset.get` (`putAsset` answers `null` through a host that offers `asset.put` alone); reading needs `asset.get`. |
| 2026-12-20 | P2: the package is `kition-package/2`; a manifest naming any other format, `kition-package/1` included, is refused. |
| 2026-12-21 | Departures: Table builds and parses `kition-asset:` references with the SDK's helpers (R5). |
| 2026-12-21 | K4 says what K3 lets a headless run do; the Table departure is gone. |
| 2026-12-22 | K1, K4: an agent's command in an open editor keeps its attachments through the session's `agentAttachments`. |
| 2026-12-22 | H3: `getAsset` keeps the files read last up to 32 MiB a host, no longer every file. |
