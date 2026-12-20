## Platform rules

This kit follows the standards of the [Kition SDK](https://github.com/KitionAI/kition-sdk), which
bind all 16 kits. Each rule has an id and names the check that enforces it; read the one page your
change needs, not all of them.

| You are about to | Read |
| --- | --- |
| Change this kit for the first time | [The architecture map](https://github.com/KitionAI/kition-sdk/blob/main/docs/architecture/README.md) |
| Add or change a command, a parameter or what a read returns | [Commands](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/commands.md), [agent interface](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/agent-interface.md) |
| Add or rename a stored field, an enum value or a unit | [Vocabulary](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/vocabulary.md); look the word up first with `node ../kition-sdk/tools/vocabulary.mjs --find <word>` |
| Keep anything outside the document's file, or store an attachment | [Document data](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/document-data.md), [kit assets](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/kit-assets.md) |
| Add, move or rename a top-level entry, a `docs/` file or a shared file | [Kit repository](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/kit-repository.md) |
| Add or change a case or an expected result | This kit's [quality reference](quality.md), [quality terms](https://github.com/KitionAI/kition-sdk/blob/main/docs/standards/quality-terms.md) |

With kition-sdk checked out beside this repository, look a rule up with
`node ../kition-sdk/tools/docs.mjs --rule <page>:<id>` (for example
`--rule standards/document-data:D17`), and list the pages to read before you change a path with
`node ../kition-sdk/tools/docs.mjs --for kition-<kit>/<path>`.

Before you finish, `node ../kition-sdk/tools/vocabulary.mjs --kits <kit>` reports no `violation`
that was not there before.
