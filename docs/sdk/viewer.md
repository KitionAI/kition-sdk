---
layer: guide
summary: The read-only KitionViewer: showing a file in your page by its name, what a viewer may take out, the files it opens, your assistant on the document, loading.
read-when: You preview attachments (.docx, .xlsx, .pptx, .pdf and more) read-only in your page, optionally with your own assistant answering about the open file.
deeper: embed.md#two-modes-an-editor-or-a-read-only-viewer-with-your-assistant, url.md#a-read-only-viewer
---

# Viewer: preview many kinds of file, and ask your assistant about them (`KitionViewer`)

Most files in an OA or CRM system are attachments: a contract in `.docx`, a quote in `.xlsx`, a
proposal in `.pptx`, a receipt in `.pdf`. People open them to read, not to edit. `KitionViewer`
shows any of them in your page with one call: it picks the kit by the file's name, opens the file
read-only, and leaves out the kit's ribbon tabs. Next to it, your own assistant can answer
questions about the open document; it cannot change it either.

The viewer is the read-only form of [the embed](embed.md) (`KitEmbed 1.9`, EM32 in
[the embed set](../platform/sets/embed.md)). To let a person edit, see
[Two modes](embed.md#two-modes-an-editor-or-a-read-only-viewer-with-your-assistant).

## Show a file

```ts
import { EmbedError, KitionViewer, type EmbedKitRoute } from '@kition/sdk/embed'

// The kit packages you host, with the file extensions each opens (with their dot).
const kits: EmbedKitRoute[] = [
  { id: 'kit.doc', url: 'https://kits.example.com/doc-ui/', extensions: ['.docx'] },
  { id: 'kit.sheet', url: 'https://kits.example.com/sheet-ui/', extensions: ['.xlsx', '.xls', '.csv'] },
  { id: 'kit.slide', url: 'https://kits.example.com/slide-ui/', extensions: ['.pptx'] },
  { id: 'kit.pdf', url: 'https://kits.example.com/pdf-ui/', extensions: ['.pdf'] },
  { id: 'kit.note', url: 'https://kits.example.com/note-ui/', extensions: ['.md'] },
]

try {
  const viewer = await KitionViewer.mount(element, {
    file: { id: attachment.id, name: attachment.name }, // the name picks the kit
    kits,
    storage: {
      read: async (id) => ({ bytes: await fetchBytes(id), version: await currentVersion(id) }),
      stamp: (id) => currentVersion(id), // the version without the bytes; null when it is gone
    },
  })
  await viewer.ready()
} catch (error) {
  if (error instanceof EmbedError && error.code === 'unsupported-file') showDownloadLink(attachment)
  else throw error
}
```

- `npx -y @kition/cli kit export doc sheet slide pdf note --out kition` writes the kit folders above
  and `resources/`, the fonts they share, when one of them brings any: host what it wrote as it is on
  the kits' origin
  ([embed.md](embed.md)).
- The storage needs only `read` and `stamp`. The viewer writes nothing: the kit's saves are
  refused, it is given no way to make new files, and it keeps no KDM state.
- A file no listed kit opens rejects with `EmbedError` `unsupported-file` before anything loads:
  offer a download. `kitForFile(name, kits)` answers the same without mounting, so a list of
  attachments can show "Preview" only where it works.
- When two kits open the same extension (`.html`: HTML edits it, Doc only views it), the first in
  `kits` opens it.
- The handle has `kit`, `mode` (always `view`), `ready()`, `on('error' | 'notify' | 'newerKit')`,
  `setTheme`, `setLocale`, `check()`, `agentPort()` and `destroy()`. It has no `save`, no draft
  and no commands.
- `identity`, `locale`, `theme` and `timeoutMs` are as in [the embed](embed.md).

### What a viewer may take out

Use `display` to mark a contract with the reader’s name and withhold download, export, print and copy.

```ts
await KitionViewer.mount(element, {
  file, kits, storage,
  display: {
    permissions: { download: false, export: false, share: false, copy: false },
    watermark: { text: `${user.name} · Confidential` },
  },
})
```

The shell draws the watermark over the document in every mode and repeats it on every page
sent to the host printer. The mark is a visual deterrent. Anyone with the original file
still has its unmarked bytes. Enforce access in your storage and download endpoints.
If the shell cannot mark a print PDF, it reports a print failure and withholds the job.

| Setting | Effect |
| --- | --- |
| `export: false` | Removes the shell’s export and print commands and shortcuts. The host refuses export writes and print requests. |
| `download: false` | Removes the frame’s browser download grant and the shell’s download and Save a Copy commands. |
| `copy: false` | Blocks copying, cutting and dragging content out of the frame, including clipboard writes by the connected kit. The shell’s search field still supports native text editing. Omit `copy` to allow it. |

A reader can still take screenshots. The host’s assistant can still read through the agent port.
A read-only canvas can show the engine’s selection outline without edit handles. With
`KitionEmbed.mount`, `ui.panels: []` gives the panel columns’ space back to the document.
Kits acquire these shell behaviors when their editor package is rebuilt with the updated shell.

## The files it opens

<!-- viewer-formats:begin (generated by tools/viewer-formats.mjs from the kits' kit.json) -->
| Kit | Opens (it also edits these) | Opens read-only only | Tested in the viewer |
| --- | --- | --- | --- |
| `kit.doc` | `.kdoc`, `.docx`, `.dotx`, `.dotm` | `.html`, `.htm` | yes: opens read-only, the assistant reads it |
| `kit.sheet` | `.ksheet`, `.xlsx`, `.xlsm`, `.xltx` | `.xltm`, `.xls`, `.xlt`, `.et`, `.ett`, `.xlsb`, `.ods`, `.csv` | yes: opens read-only, the assistant reads it |
| `kit.slide` | `.kslide`, `.pptx`, `.potx` | `.potm` | yes: opens read-only, the assistant reads it |
| `kit.pdf` | `.pdf` | — | yes: opens read-only, the assistant reads it |
| `kit.note` | `.md`, `.markdown` | — | yes: opens read-only, the assistant reads it |
| `kit.board` | `.kboard` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.cad` | `.kcad`, `.dxf` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.design` | `.kdesign` | `.fig`, `.sketch` | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.film` | `.kfilm` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.html` | `.html`, `.htm` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.layout` | `.klayout` | `.idml` | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.motion` | `.kmotion` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.photo` | `.kphoto`, `.psd`, `.psb` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.scene` | `.kscene` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.table` | `.ktable` | — | not yet: read-only holds, its look in a viewer is not reviewed |
| `kit.vector` | `.kvector`, `.svg` | `.ai`, `.eps` | not yet: read-only holds, its look in a viewer is not reviewed |
<!-- viewer-formats:end -->

`.doc`, `.ppt`, pictures (`.png`, `.jpg`) and plain text (`.txt`) are not opened yet: they get
`unsupported-file`.

"Tested" means [examples/viewer-chat](../../examples/viewer-chat)'s end-to-end test opens a file
of that kit read-only, without ribbon tabs, and its assistant reads it and is refused a write.
Some kits still show more than a viewer needs (Note its File and View menus, Sheet its formula
bar, PDF its comment tools); fixes in the kits' shared editor shell reach them with their next
release.

## Ask your assistant about the document

The chat is your page's, and the model runs on your server. `viewer.agentPort()` is the open
document as an MCP server; relay it to your server with `relayAgentPort`, and give your model its
tools:

```ts
import { relayAgentPort } from '@kition/sdk/embed'

void relayAgentPort(viewer.agentPort({ label: 'Assistant' }), {
  next: async () => { /* the next MCP request for this viewer from your server, or null */ },
  reply: async (message) => { /* send the viewer's answer back to your server */ },
})
```

On the server, `createAgentRelay()` of `@kition/sdk/script/node` is the other end: your model's
MCP client calls `relay.request(message)`, and the page takes it with `next` and answers with
`reply` ([agent.md](agent.md), EM19). Bind each relay to the signed-in person's page and the file
they have open.

What the assistant can do:

| It can | It cannot |
| --- | --- |
| Read the document with `<prefix>_inspect` (JSON and a picture) | Change it with a command or a model operation. Writes answer `read-only` |
| Discover reading commands with `<prefix>_commands` and call them with `<prefix>_run`, or run one in a `<prefix>_batch` with optional object loads | Run commands without an explicit `mutates: false` declaration, or use Undo or Redo |
| Read its objects: `<prefix>_query`, where the kit has an object model | Make a draft for the person to merge: a viewer has none |
| List what the kit finds wrong: `<prefix>_check`, where the kit checks | Open another file |

`<prefix>` is the kit's name. For example, find `cell.get` with `sheet_commands` and pass
`steps: [{ command: 'cell.get', params: { cell: 'F3' } }]` to `sheet_run`. For PDF, use
`pdf_run` with `text.extract` and a `pages` array to read beyond the initial preview.
The port checks every step before running any. Reads use the live document without saving or
opening a draft, even when a call asks for one.

[examples/viewer-chat](../../examples/viewer-chat) is a page with attachments, a viewer and a chat
panel. Its assistant is a Mock AI that answers from what the viewer reads, with no model and no
key; set three environment variables and the same seam talks to a model behind an
OpenAI-compatible chat-completions endpoint, offered only the read tools.

## How much loads

A kit package is the kit's editor: its engine (WebAssembly) and its interface. The packages of the
kits above are 19 MB (Note) to 34 MB (Doc) on disk; most of it is the engine, which compresses to
about 40%. The fonts are apart, in the `resources/` folder the kits share, and the browser downloads
only those a document needs. It downloads a package the first time a file of that kind opens and
keeps it in its cache after, per the cache headers your kit origin sends: files whose names carry a
content hash (under `assets/` and `resources/`) can be cached for long, the rest should be
revalidated. Opening a second file of the same kind downloads the file and any font that no file
before it needed; what has no content hash is checked for changes and downloaded again when it
changed. What the browser has dropped from its cache since, it downloads again too.

## Without code in your page: URL embedding

The embed server shows the same read-only page in an iframe from a signed URL: sign the open
token with `perms` that allow no edit, and add `&toolbar=none` ([url.md](url.md#a-read-only-viewer)).
Asking an assistant needs `KitionViewer` in your own page: the URL page has no channel to your
agent.
