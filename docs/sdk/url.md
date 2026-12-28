---
layer: guide
summary: URL embedding with @kition/sdk/embed/server: run the embed server, mint a signed iframe URL, answer its HTTP callbacks, hear the editor, security notes.
read-when: You cannot run the embed in your own page and want your server to mint an iframe URL for one person and one file, to edit or to read.
deeper: ../platform/url-embedding.md, embed.md
---

# URL embedding: a kit editor in an iframe (`@kition/sdk/embed/server`)

For integrators that cannot run [`@kition/sdk/embed`](embed.md) in their own page:
your server mints a URL, your page frames it, and the **embed server**
(`@kition/sdk/embed/server`) shows the kit's editor and reads and writes the document through
HTTP callbacks to your server. Single-user. Design: [url-embedding.md](../platform/url-embedding.md).
A runnable example is `examples/url-embed` (`node examples/url-embed/serve.mjs`).

```html
<iframe src="https://docs.example.com/v1/open?token=ko1.…" allow="clipboard-read; clipboard-write; fullscreen; microphone"></iframe>
```

## 1. Run the embed server

```sh
npm i @kition/sdk
```

It needs Node 20.6 or later, and brings `@kition/sdk/embed` (the editor page's
module) and `@kition/sdk/sync` with it.

```ts
import { startEmbedServer } from '@kition/sdk/embed/server'

await startEmbedServer({
  id: 'docs-example',                   // the `aud` your tokens name
  secret: process.env.DOC_SESSION_SECRET, // ≥ 32 characters, signs the page's sessions
  integrators: [{
    iss: 'acme.app',                     // the `iss` your tokens name
    keys: [{ kid: 'acme-1', publicKey: '<base64url Ed25519>', tenant: 'acme', iss: 'acme.app' }],
    callbackUrl: 'https://app.acme.com/kition',
    secret: process.env.ACME_CALLBACK_SECRET, // shared with you; signs every callback
    origins: ['https://app.acme.com'],   // who may frame the editor
  }],
  kits: [{ id: 'kit.note', path: 'note-ui/', extensions: ['.md'] }], // one entry per kit package you serve
  kitsUrl: 'https://kits.example.com/',  // kit packages, on another origin (or kitsDir + kitsPort)
  host: '0.0.0.0',                       // default 127.0.0.1
  port: 8080,
})
```

The kit packages are the folder `npx -y @kition/cli kit export note --out kition`
writes ([cli.md](cli.md#kits-for-a-web-server-of-your-own)): `note-ui/` and, beside
it, `resources/`, the fonts the kits share, for a kit that brings any. `kitsUrl` is where you host that folder;
`kitsDir` is the folder itself, for the server to serve on `kitsPort`.

`createEmbedServer(config)` gives the same as a Node `http` handler for your
own server. The editor page's module is the installed `@kition/sdk/embed`'s
`dist`; `embedDir` names another.

Or run it with no code of your own, from a file holding those options (`.json`,
or a module whose default export they are, so secrets can come from
`process.env`):

```sh
npx -p @kition/sdk kition-embed-server ./embed-server.config.mjs   # or kition-embed-server, once installed
```

## 2. Mint the iframe URL

On your server, for a person you signed in and a file they may open, sign an
open token (`ko1.`, the same as managed co-editing,
[managed-collab.md](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/managed-collab.md) section 1) with
`signOpenToken` from `@kition/sdk/sync/openToken` (or the Rust crate
`kition-open-token`):

```ts
const token = await signOpenToken({
  iss: 'acme.app', aud: 'docs-example', tenant: 'acme',
  sub: user.id, name: user.name,
  file: 'res-42',            // your immutable file id
  version: 'v7',             // the version you open
  doc_key: 'res-42.g3',      // the file's generation: change it when the file is replaced
  perms: { edit: true, comment: true, download: true, share: false, export: true },
  watermark: null,           // or { text: 'Ann · Confidential' }
  iat: now, exp: now + 300,  // at most an hour; a few minutes is enough
}, 'acme-1', privateKey)
const src = `https://docs.example.com/v1/open?token=${encodeURIComponent(token)}`
```

Decide `perms` from your own ACL at that moment. The token only opens the
page: the page then works on a session the embed server signed (8 hours by
default), and drops the token from its address.

| `perms` | The editor |
| --- | --- |
| `edit` | Edits and saves |
| `comment` (without `edit`) | Read-only content, comments, saves the comments |
| neither | View only; the embed server refuses its writes (`403`) |
| `download`, `export`, `share` | Shows Download, Export and Print, Share only when true |
| `watermark` | Drawn over the document |

### A read-only viewer

For a person who only previews the file (an attachment in an OA or CRM record), sign the token
with `perms` all `false` except what they may take out, and add `&toolbar=none` to the URL:

```ts
const token = await signOpenToken({ /* as above */ perms: { edit: false, comment: false, download: false, share: false, export: false }, watermark: { text: 'Ann · Confidential' } }, 'acme-1', privateKey)
const src = `https://docs.example.com/v1/open?token=${encodeURIComponent(token)}&toolbar=none`
```

- The editor opens view only, and the embed server refuses every write of the session (`403`).
- `toolbar=none` shows the document without the kit's ribbon tabs (`full`, the default, shows
  them; another value answers `400`). It is a choice of interface, not a permission, so it is not
  in the signed token.
- The file's name picks the kit from `kits`; a file no listed kit opens answers `415`, so link it
  as a download instead.
- Asking an assistant about the document needs the viewer in your own page
  (`KitionViewer.mount`, [viewer.md](viewer.md)): the URL page has no channel to your agent.

## 3. Answer the callbacks

The embed server calls, under your `callbackUrl`:

| Request | Answer |
| --- | --- |
| `HEAD /files/{file}` | `200` with `X-Kition-Version` and `X-Kition-Name` (the file name picks the kit); `404` |
| `GET /files/{file}` | `200` with the bytes and `X-Kition-Version`; `404` |
| `PUT /files/{file}` with `If-Match: <version>` | `200 {"version": "<new>"}`; `409` with `X-Kition-Version` when the file moved on or `X-Kition-Doc-Key` is not its generation |
| `GET /files/{file}/data` | `200` with the document data body, `X-Kition-File-Stamp` and `X-Kition-Data-Version`; `404` none; `501` not kept |
| `PUT /files/{file}/data` with `X-Kition-File-Stamp` and `If-Match: <data version>` (or `If-None-Match: *` when none is kept) | `200 {"version": "<new>"}`, written whole; `409` with `X-Kition-Data-Version` when the data moved on (two people commenting at once); `501` not kept |

The document data is the KDM state and the comments part of the file,
committed together. Its body is the KDM state's length (4 bytes, big-endian;
0 when there is none), the KDM state (the snapshot's length, 4 bytes
big-endian, the snapshot, the blobs; opaque to you), then the comments part's
JSON (`kition-comments/1`; nothing when there is none). The comments part is
public: read it for an inbox or search without the editor. For a file that
cannot hold comments (`.md`) it is their only copy: without the `/data`
callbacks such comments last only the session. `documentDataBody` and
`splitDocumentData` from `@kition/sdk/embed/server` build and split the body.

Every request carries `X-Kition-Timestamp`, `X-Kition-Subject` (the token's
`sub`), `X-Kition-Doc-Key`, and `X-Kition-Signature: v1=<hex>`, the
HMAC-SHA256 with your callback secret of

```text
METHOD "\n" path-and-query "\n" timestamp "\n" hex(SHA-256(body))
```

Verify it before anything else, and refuse a timestamp more than 300 s off:

```ts
import { verifyCallback } from '@kition/sdk/embed/server/callbacks'
if (!verifyCallback(secret, { method: req.method, path: req.url, headers: req.headers, body })) return res.writeHead(401).end()
```

Versions are yours (opaque strings that change on every write). Never accept
a write without checking `If-Match` against the current version: that is what
keeps two open tabs, or a stale one, from writing over each other.

## 4. Hear the editor

The page posts `{ kitionDocument: 1, event: 'ready' }` and
`{ kitionDocument: 1, event: 'saved', version }` to its parent.

## Security notes

- The embed server keeps no document: every read and write is a callback to you.
- The page's content security policy allows only the embed server's scripts, only
  `kitsUrl` frames, and only your `origins` as framers.
- Display permissions (`download`, `export`, `share`, `watermark`) are what
  the editor shows; they do not stop a person who can read a document from
  copying it.
