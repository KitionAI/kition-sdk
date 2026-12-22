---
layer: standard
summary: The vocabulary check and its lock file: the rules S1-S7, C1-C4, X1-X2 that tools/vocabulary.mjs applies to every kit, and who may change its lists.
read-when: You read a finding of tools/vocabulary.mjs, change a kit's schema or command catalogue so that the check fails, or change the lock or the known list.
rules: S1-S7, C1-C4, X1-X2, L1-L3
checked-by: tools/vocabulary.mjs; tools/vocabulary.test.mjs; .github/workflows/vocabulary.yml
deeper: vocabulary.md, ../development.md#the-vocabulary-gate, ../platform/sets/model.md#stored-values
---

# Vocabulary lock: the check that keeps the kits on one vocabulary

The [vocabulary](vocabulary.md) says which name, shape and unit each concept has. This page says
how `tools/vocabulary.mjs` holds the 16 kits to it: the rules it applies to stored fields (S),
command parameters and reads (C), the two sides together (X), and who may change the lists it
reads. The principle: the rules are not kept by memory but by a check. Each kit's own check stops a
new finding it can see alone in the commit that brings it; the findings that compare kits (S1, C1)
show in kition-sdk's run over all kits, the next night.

The tool reads each kit's stored model (`model/schema.json`), the command catalogues the kit keeps
beside its engine, the catalogues in `packages/script/kits/` and `schemas/shared-types.json`, and
compares them with the concept list `tools/vocabulary-concepts.json`. Where and when it runs is in
[the vocabulary gate](../development.md#the-vocabulary-gate).

## What the check reports

Each finding has a rule, a kit, a side (`storage`, `shared`, `param`, `output`), a path, a check
name, the current name or unit and, where the tool knows it, the one to use (otherwise none).
Its severity is `violation` (the rule is clear and the data says so) or `review` (a heuristic,
such as a unit read from a description); a few heuristic checks report violations. The gate fails
on any finding whose id is not in `tools/vocabulary-known.json`, whatever its severity.

Besides the rules below, the tool reports three rules of the vocabulary under their own ids: W1
(a banned name in storage), W3 (a parameter or read key not in lower camel case) and W6 (a tag other than
`kind` in storage).

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| S1 | **One stored name, one unit and kind across kits.** A field name stored by two or more kits (and the shared types) has the same unit for every quantity but a length and the kit's own time unit, which differ by kit on purpose. `width`, `height`, `rotation`, `opacity`, `fontSize`, `duration`, `delay` and `lineSpacing` are numbers in every kit; a shared union keeps its declared alternatives (`lineSpacing`: a line multiple, `{points}` or `{atLeast}`). | `tools/vocabulary.mjs` (the run over all kits: competing declared units of one kind, and a kind other than a number for the eight names, for review; unions and registered kinds are skipped) |
| S2 | **No copy of a shared type.** A kit's definition with the same members as a shared type is a violation; one whose members mostly overlap, or that has a shared type's name with other content, is for review. A colour stored as a number tuple, `{r, g, b}` or a number list is a violation; a colour stored as a string or as a kit's own colour type is for review. | `tools/vocabulary.mjs` (same members: at least two on each side, of compatible kinds; mostly: three or more matching members and 60% overlap; the name and colour checks have their own exemptions) |
| S3 | **Stored keys, nulls and units.** A stored member name is lower camel case and carries no unit; no member defaults to `null`; a quantity has the kit's unit (its length and font-size unit, degrees, ratios, its time unit, beats for a position in music); a positive angle runs from the x axis towards the y axis (KitModel M29); film and motion ticks are a JSON integer, not a decimal string; a date is not a number. A shared type in points used by a kit whose length unit is not points is a finding. | `tools/vocabulary.mjs` (stored `null` defaults, a fixed pattern of unit suffixes, and an angle described as counterclockwise outside the 3-D kit); review of such an angle finding against the axis direction and sign |
| S4 | **Stored enum values are plain words.** Each stored enum value is a lower camel case word, not a file format's abbreviation, a capitalised word, a number or a label, unless `exceptions` in `tools/vocabulary-concepts.json` registers it. The names of the notes, `a` to `g`, are words in an enum that has all seven. | `tools/vocabulary.mjs` (string values; a numeric enum is not checked) |
| S5 | **Stored tuples only where the order is known.** A stored tuple is a point or a vector, a colour's own components or a cubic Bezier's control points; any other tuple is a violation and becomes an object with named members. | `tools/vocabulary.mjs` (classifies a tuple by its name, description and shape) |
| S6 | **No abbreviated stored member names.** A stored member name built on a file format's abbreviation (`col`, `num`, `fmt`, `val`, `vert`, `rtl`, ...) is a finding that names the word to use. | `tools/vocabulary.mjs` (a fixed list of abbreviations, with type filters) |
| S7 | **One concept, one stored name.** A name the tool lists as another name of a concept (`bidi` for `rightToLeft`, `firstCol` for `firstColumn`, `gridSpan` for `columnSpan`, ...) is a finding, and so is a member that restates a sibling (`spaceAfterAuto` beside `spaceAfter`), and a stored value in another form than the shared types give it: a gradient stop's place is `position` (not `offset`), a manual kerning's is `amount`, a stroke's cap is `flat`, `round` or `square`. | `tools/vocabulary.mjs` (the concept list's other names, a fixed list of sibling suffixes, and `sharedForms` in the concept list) |
| C1 | **Parameter units.** A parameter has the kit's unit for its quantity and no unit in its name; a positive angle runs from the x axis towards the y axis; across kits one parameter name has one unit and kind (as S1). A film or motion time parameter is declared in ticks; a `{seconds}` form is a finding. | `tools/vocabulary.mjs` (recognised units and suffixes, counterclockwise descriptions outside the 3-D kit, and, in the run over all kits, the comparison of S1); review of an angle finding against the axis direction |
| C2 | **Parameter and read names.** A parameter or read member uses no name the concept list bans for it (`target` where `id` is meant), and a tag in a parameter or a read is `kind`. | `tools/vocabulary.mjs` (the concept list's banned names; tags declared in command schemas are not collected as in storage) |
| C3 | **Parameter and read enum values.** An enum in a parameter or a read follows S4. | `tools/vocabulary.mjs` (string values) |
| C4 | **A parameter has its field's unit.** A parameter with the name of a field the same kit stores has that field's unit. The match is by name. | `tools/vocabulary.mjs` (a declared unit of the same category as the field's; value types are not compared) |
| X1 | **Read and written under one name.** Within a kit, a concept a read output names one way and a parameter names another is a finding (on the side that departs from the concept list). It applies where a kit's catalogue declares read outputs. | `tools/vocabulary.mjs` (recognised concept names in declared read outputs and parameters); shapes and `set` round trips: `crates/kition-kdm/tests/set_text.rs` and each kit's tests |
| X2 | **The lock is what the code gives.** `node tools/vocabulary.mjs --check --lock schemas/vocabulary.lock.json` fails when the committed lock differs, byte for byte, from what `--write-lock` writes now. The ordinary gate (`--check` in `.github/workflows/vocabulary.yml`, each kit's Stop hook and CI) does not pass `--lock`, so X2 runs only when asked. | `tools/vocabulary.mjs` (`--lock`, run by hand: no automatic run passes it, so the lock can drift from the code between runs); `tools/vocabulary.test.mjs` |
| L1 | **The lock is generated.** `schemas/vocabulary.lock.json` is what `node tools/vocabulary.mjs --write-lock` writes: the concept list, the units per kit, the shared types' members, and every stored, parameter and read entry with its sources. It is not edited by hand. | `tools/vocabulary.mjs` (X2, with `--lock`); review of the pull request |
| L2 | **The lists change only with the owner's approval.** A change to `schemas/vocabulary.lock.json` or `tools/vocabulary-concepts.json`, and writing the known list again (`node tools/vocabulary.mjs --write-known tools/vocabulary-known.json`, which accepts every current finding), need the owner's approval ([the vocabulary gate](../development.md#the-vocabulary-gate)). | review of the pull request that changes one of these files, for the owner's approval |
| L3 | **The known list only gets shorter.** A new finding fails `--check`; when a kit clears a finding, its id is deleted from `tools/vocabulary-known.json`. | `tools/vocabulary.mjs` (`--check` fails on a new finding; a `--check` over all 16 kits also fails on a known id that no longer occurs, `stale known finding: <id>`, and a run over some kits notes such an id of its own kits without failing); review for deletions |

## Why

**S1, C1.** A field that is seconds in one kit and milliseconds in another, or a ratio in one and a
percentage in the next, is right in each kit and wrong as soon as an agent uses both; only a check
across kits sees it.

**S2, S5, S6, S7.** A copied type, an ordered tuple, an abbreviation and a second name each start
as one kit's local choice and become a second form every reader must know.

**S3, S4, C2, C3, C4, X1.** These are the vocabulary's rules (W1 to W9) applied where the data is.
A finding names the name or unit to use where the tool knows it, so the session that caused it
can fix it at once.

**X2, L1 to L3.** A list anyone may rewrite protects nothing. Accepting a finding or a new word is a
decision, the same as changing an expected result, so it is the owner's; a lock that is generated
and compared shows every such decision as a diff.

## Examples

Findings as the tool reports them (`--json`), shortened:

```text
S1  design  storage  rotation                 enum -> number   (the other kits store a number)
S3  scene   storage  RenderSettings.height    px -> m          (the kit's length is metres)
S6  doc     storage  ColorKept.val            val -> value
C2  design  param    arrange.reorder target   target -> id
C1  scene   param    render.set width         px -> m          (the kit's length is metres)
```

To see a kit's findings: `node tools/vocabulary.mjs --kits slide` (it only reads files). To
check as the gate does: `node tools/vocabulary.mjs --kits slide --check`.

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| X2, L1 (lock) | `schemas/vocabulary.lock.json` | Matches what the code generates as of 2026-12-20, but no automatic run passes `--lock`, so a later change to a kit's schema or catalogue leaves it behind until someone runs `--check --lock` and regenerates it. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-06 | The rules S1 to S4, C1 to C4 and X1. |
| 2026-12-09 | S5, S6 and S7. |
| 2026-12-20 | First version of this page. X2 (the lock compared with the code, with `--lock`). |
| 2026-12-20 | L3: a `--check` over all kits fails on a known id that no longer occurs; a single-kit run notes it. The lock regenerated and the known list cut to the current findings. |
| 2026-12-22 | S4: the names of the notes. |
