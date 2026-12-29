---
layer: guide
summary: The typed object model of @kition/sdk/script: one script on an embedded editor, in Node with the WebAssembly engine, or through a headless executable.
read-when: You write TypeScript that reads and edits a document as typed objects, in a page with an editor or in Node, and need how to open the document.
deeper: headless.md
---

# Script: the object model (`@kition/sdk/script`)

The full reference is [the object model reference](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/object-model.md).

`@kition/sdk/script` reads and edits a document as typed objects, batched into one change per `sync()`.
The same script runs in three places:

| Where | How it opens a document |
| --- | --- |
| A page with an embedded editor | `editor.document(noteKit)` on an editor of `@kition/sdk/embed`, with the typings of its kit, `noteKit` of `@kition/sdk/script/kits/note` (the editor's own engine and undo history) |
| Node, in process | `openKitPackage(folder)` of `@kition/sdk/script/node`: the kit's WebAssembly engine loaded in Node |
| Node, headless executable | `openHeadless(binary, file, options)` runs the kit's native engine through the [Kits Service](hosts.md) |

With the [CLI](cli.md#installing-it) on your `PATH`, pass `executable: 'kition'` to start
`kition serve`. Set `KITION_KIT_NOTE_BINARY` to the executable path shown by
`kition kit info note` after `kition kit install note`. If you omit `executable`, the helper
uses `KITION_KITS` or looks for the [SDK bundle](distribution.md)'s standalone `kition-kits`
program on your `PATH`.

```ts
import { openHeadless } from '@kition/sdk/script/node'
import '@kition/sdk/script/kits/note'

const file = await openHeadless(process.env.KITION_KIT_NOTE_BINARY!, 'Review.md', { executable: 'kition' })
const note = await file.model()
// ... edit through typed proxies, then:
await file.save()
await file.shutdown()
```

No call waits for ever. The service has a minute to start and answer (`startTimeoutMs`) and is stopped
when it does not; a request has ten minutes (`requestTimeoutMs`), more than the service gives a kit, and
fails with the reason `call_timeout` after that. Both are options of `openHeadless` and
`KitsService.launch`, in milliseconds, and `Infinity` is no limit. A request that failed so may still have
changed the document or its file: look before you send it again. When the service writes something that is
not its protocol, every request that waits fails with the line it wrote. An answer without what the
[service's schema](hosts.md) requires fails its own request, and the document here keeps the state it
had; a save that failed so may have written the file. A request larger than the service reads, 64 MiB,
is refused and not sent. When the service cannot read a request for another reason, such as parameters
nested too deep, its error names no request: that request fails with `call_timeout` when its time is over,
and with `Infinity` it never does. `file.state` is the state of the last answer, also when you send a save
and an edit together.

`openKitPackage` takes a kit's editor folder as `kition kit export note --out kition`
([cli.md](cli.md#kits-for-a-web-server-of-your-own)) writes it, with the fonts beside it:

```ts
import { readFileSync, writeFileSync } from 'node:fs'
import { openKitPackage } from '@kition/sdk/script/node'

const notes = await openKitPackage('kition/note-ui') // its fonts: kition/resources/
const review = notes.open('Review.md', readFileSync('Review.md')) // or notes.create('Review.md')
const model = await review.model()
// ... edit through typed proxies, then:
await review.saveTo((bytes) => writeFileSync('Review.md', bytes))
```

`saveTo` counts the document as saved, and its `saved` event is heard, once the function you give it
has written the bytes. When it throws, `saveTo` rejects with that error and the document stays unsaved.
The event says that the write is complete, not that nothing is left to save: before you close a document
on it, read `review.dirty`, which tells whether the document has changes its file does not hold. A document
that changed while it was written has, also when it was changed back meanwhile, until the next `saveTo`.
An engine that tells no `revision` cannot say so: `saveTo` then rejects and writes nothing.
An engine exported with Kition Base's `export_kit_document!` tells one.
`review.save()` answers the bytes of a copy, for a download or an export, and leaves the document as it
was; with a file name it answers them in that name's format, when the kit writes it.

The engine reads the fonts a document needs from `resources/` beside that folder (`{ resources }` as the
second argument names another), else from the `resources/` of the Kition home (`~/.kition`, or
`KITION_HOME`), where `kition kit install note` puts those the kit installs and
`kition resources fetch note`, for an installed kit, all of them. It downloads nothing: a file or a
command whose text it must measure with a font that is in neither is refused, and the error names
the font and the command that gets it. The npm package `@kition/note` has none of these files; its
engine alone has only the few faces it begins with.

Typings per published kit: `@kition/sdk/script/kits/<kit>` (generated from each kit's schema).

Objects are named as the kit's own tools name them where its schema declares tool ids
([object model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/object-model.md)): a proxy's `id`, a ref field's
value, and a batch's `refs` read `item:10` rather than a KDM object id, so a script, an agent's
inspect, and the kit's diagnostics share one id space. Other objects keep their KDM object ids.
Examples: [examples/sdk-scripts](../../examples/sdk-scripts).

Kition kit platform: the [object model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/object-model.md); exchange and transactions (origins,
undo) in the [Kit Data Model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/model.md).
