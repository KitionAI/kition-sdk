# A kit's format page

Every kit has one page that says what its files hold: `docs/format.md` in the kit's repository.
All 16 pages have the same sections in the same order, so a reader who knows one page finds the
same thing in the same place on the next. Part of the page is generated from the kit's
`model/schema.json`; the rest is written by hand. The layers the page builds on are in
[Data architecture](data-architecture.md).

## Sections

| Section | What it holds | Written |
| --- | --- | --- |
| The file and its entries | The kit's Kition format (its media type and extension, `KitModel` M25 to M27) and its two error codes (the kit's "not this format" and "too new"; `damaged` is the same in every kit), any entry it adds to the container; or, for a kit without one, its own file and why | by hand |
| Object types | Every type of the schema, the root first: each field's kind, its described value, whether it is optional or read-only; the members of each described `json` field and the entries of each `map`; the marks of each `text` field | generated |
| The kit's own value types | Values that are not shared types: an example of each and what the definitions below do not say (a slide transition, a cell format) | by hand |
| Definitions | The value shapes the schema defines once in its `definitions` and names by `type` (a kept part, a group whose children are groups), each with its members and variants; shown only when the schema has definitions | generated |
| Shared types | The shared types the format stores, each linked to its definition | generated |
| Units | M29's units, and the domain units the kit keeps (metres, pixels, characters), with the values they apply to | by hand |
| Kept members | Members the kit keeps for a file format and writes back unchanged (kept XML, a legacy palette index), which an editor or an agent never reads | by hand |
| What can be linked to | The `view` members a link to this kit's files may name (`slide`, `cell`, `time`), and the ids they take (`KitLinks`) | by hand |
| Round trip | For each interchange format: what is read into the model, what is kept and written back, what is lost | by hand |
| Not yet described | Every value the schema does not describe (`Schema::undescribed`); the section is empty when the schema is complete | generated |
| A minimal file | A small `content.json` with every line explained | by hand |

## Generating the page

```sh
node <kition-sdk>/tools/format-page.mjs <kit-repository>            # writes docs/format.md
node <kition-sdk>/tools/format-page.mjs <kit-repository> --check    # exits 1 when it is out of date
```

The tool reads the kit's schema (`model/schema.json` or `crates/kdm/kdm-model/model/schema.json`,
or the one `--schema` names) and `schemas/shared-types.json`, and writes the generated sections
between `<!-- kition-format:begin ... -->` and `<!-- kition-format:end -->`. The hand-written
sections stay as they are; a page that does not exist yet is made with every section's heading.
`--out <file>` writes elsewhere. To change a generated section, change the schema: a field's
`members`, `entries`, `prefixes` (shown as `stroke:…`), `entriesType`, the description of a `json`
field's whole value (`items`, `tag` and `variants`, ...), its `description`, the schema's
`definitions` and marks with their `unit`, `values`, `default` and `description`
([`KitModel`](sets/model.md#schema) M31) are what the page shows. A definition's name links to its
section on the page; a shared type's to the shared types page.

`node tools/format-page.mjs --shared-types` writes the [shared types page](shared-types.md) that the
kit pages link to, from the same document.

## What makes a page complete

A page is complete when its "Not yet described" section is empty: every `json` field, `map` field
and mark of the schema says what it holds. The kit's conformance test then checks that the
content it writes has the shapes the page shows (`kition_kdm::testing::conformance`):

```rust
#[test]
fn a_document_with_every_feature_conforms_to_the_schema() -> kition_kdm::Result<()> {
    let replica = build_a_document_using_every_feature()?; // the kit's own builder
    let report = kition_kdm::testing::conformance(&replica)?;
    assert!(report.is_clean(), "{report}");
    Ok(())
}
```
