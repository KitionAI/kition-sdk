---
layer: guide
summary: The typed object model of @kition/sdk/script: one script on an embedded editor, in Node with the WebAssembly engine, or through a headless executable.
read-when: You write TypeScript that reads and edits a document as typed objects, in a page with an editor or in Node, and need how to open the document.
deeper: ../platform/reference/object-model.md, ../platform/sets/object-model.md, headless.md
---

# Script: the object model (`@kition/sdk/script`)

The full reference is [the object model reference](../platform/reference/object-model.md).

`@kition/sdk/script` reads and edits a document as typed objects, batched into one change per `sync()`.
The same script runs in three places:

| Where | How it opens a document |
| --- | --- |
| A page with an embedded editor | `editor.document()` on an editor mounted with `model: true` (`@kition/sdk/embed`; the editor's own engine and undo history) |
| Node, in process | `@kition/sdk/script/node`: the kit's WebAssembly engine loaded in Node |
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

Typings per published kit: `@kition/sdk/script/kits/<kit>` (generated from each kit's schema).

Objects are named as the kit's own tools name them where its schema declares tool ids
([object model](../platform/sets/object-model.md)): a proxy's `id`, a ref field's
value, and a batch's `refs` read `item:10` rather than a KDM object id, so a script, an agent's
inspect, and the kit's diagnostics share one id space. Other objects keep their KDM object ids.
Examples: [examples/sdk-scripts](../../examples/sdk-scripts).

Kition kit platform: the [object model](../platform/sets/object-model.md); exchange and transactions (origins,
undo) in the [Kit Data Model](../platform/sets/model.md).
