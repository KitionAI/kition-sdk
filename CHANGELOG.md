# Changelog

The Kition SDK's versions (`sdk.json`), newest first. The version is that of `kition`
(`@kition/cli`) and `@kition/sdk`.

## Unreleased

- A schema field may be declared `"bookkeeping": true` (KitModel M4d): a field the kit keeps
  for its own records, such as an `updatedAt` time it stamps on every write. It is stored,
  synced, undone and saved like any other field, but every change set leaves it out (write
  receipts and `model.changes`, draft comparisons, merge summaries, two reads compared): a write
  that also stamps it answers the receipt of the write alone, and a write that only stamps
  answers an empty one. `StateDiff::without_bookkeeping` applies it to a `diff_states` result.
- No comparison of two documents reads a bookkeeping field: the schema rebuilt from
  `model.describe` keeps the flag (the guard's `others` and every comparison made with it), reads
  paired by content pair objects without it, and kition-env takes a replayed creation receipt as
  the same document as the original; `Snapshot::content` is the canonical state without it.
- A kit's edit format may also be listed in the manifest's `exports` (KHP K5): its export writes
  a new file in that format that is not the open document and may leave out the editing data
  (Kition Vector's plain SVG beside its editable `.svg`); Save and Save As still write the
  document. `tools/check-manifest.mjs` no longer refuses such a manifest, and the Export dialog
  still offers exactly `exports` (KitCommon CM-F4).

## 0.1.2

- The kit registry (`@kition/sdk/script/kits/<kit>`) registers the schemas of the kit packages
  this release ships with: `@kition/<kit>@0.1.1` for fourteen kits, `@kition/layout@0.1.2` and
  `@kition/photo@0.1.2`.
- The shared Draw controls (`InkGroup`) put the tool in hand down when it is clicked again, and
  Select puts down a pen the engine has no tool for (`ink.select`) in a kit whose only engine
  tool is its select tool.

- Kit editors suggest an editable export name, accept named size presets, and submit the
  selected format's validated fields. The common editor smoke checks the name received by the host.

- Live exports can carry ordered row and column moves alongside their rebased changes. Hosts
  and grid editors share the half-open rectangle rule for moving leases and open edits.

- The default document and session Wasm macros now forward live exports and
  touched-object queries to the kit's replica. Thread lease helpers accept
  `{ permission: 'comment' }` for editors and people with comment access.

- The editor browser gate exercises guarded plans with the built SDK worker and
  Slide WASM. It can also verify the worker and engine in a packaged Slide editor.

- Hosts and kit editors share a 20-color collaborator palette. Presence
  carries text ranges, and leases carry the holder's color. A kit can draw
  remote carets, name flags, selections and held objects by supplying its
  canvas geometry to `CollaborationOverlay`. Parsers preserve the host's color
  data and consumers resolve a display color with `colourOf(principal, sent?)`.
- Replica kits can identify the objects touched by each ordered change batch while
  keeping the open document at its current version. In a read-only preview, the
  `history-authors` capability lets the host show and clear per-author outlines.

- Live co-editors can receive ordered changes while typing, submit the rebased local changes
  and undo or redo their own submissions. Undo of a register, map key or range mark restores
  the values the writer saw when editing, even after another editor overwrites them.
  The `live-editing` Kit UI capability exposes the
  session through the existing kit bindings. Editors can guard an object edit with
  `withObjectLease` and show who holds it.

## 0.1.1

- The kit registry matches the kits' 0.1.0 schemas. `@kition/sdk/script/kits/<kit>` registered
  older schemas than the kit packages `@kition/<kit>@0.1.0` (schema version 2 to 8 where the kits
  declare 1); each module now registers its package's `model/schema.json` and names that package
  on its third line, and `tools/check-kit-registry.mjs` (CI and the release) fails when they differ.
- `@kition/sdk/editor/styles.css`: the ribbon gallery's classes are `.kui-ribbon-gallery` and
  `.kui-ribbon-gallery-item` (were `.kui-gallery` and `.kui-gallery-item`, the class names of
  Tessera's Gallery, which they clipped to 60 px high and 92 px wide). A kit that undid those rules
  for Tessera's Gallery can drop its overrides.
- Kit editors have two display modes, Menus and Classic (`KitDisplayMode` is `'menus' |
  'classic'`); Single line (`line`) and Focus (`focus`, Cmd+\) are gone, with the Focus bar, its
  strings and styles. Without a choice of the person, the host or the kit the editor opens in
  Classic (a read-only document in Menus), and Classic that does not fit steps down to Menus. A
  stored, configured or declared `line` or `focus` is not a mode. `kit.json` `ui.display` is
  `menus` or `classic`. A frame without tabs shows no mode button. Removed from
  `@kition/sdk/editor`: `FrameChrome`, `EditorFrameProps.focusTool`, the `FocusTool` type,
  `LINE_MIN_WIDTH` (now `CLASSIC_MIN_WIDTH`), the `KitDisplay` type (use `DisplayMode`),
  `DisplayModeState`'s `focus`, `toggleFocus` and `exitFocus`, and the Single line row's `primary`
  lists and marks (`CommandTab`, `CommandGroupButtons`, `DrawingInsertGroup`, `ChartInsertMenu`,
  `RibbonMenu` with its `lineLabel`, `MenuTree`, `MenuAction`, `catalogTabs` options). Removed from
  the dev host: `@kition/sdk/dev-host/line-row` and `runModeSmoke`'s `line` option. The gateway's
  editor page shows Menus only below 480 px.

## 0.1.0

- The first public version of the Kition SDK: `kition` (`@kition/cli`), `@kition/sdk`, the Kit
  Process Protocol 1, the Kit UI protocol 1 and the kit index format 1.
