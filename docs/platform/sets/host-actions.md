---
layer: contract
summary: The host actions Kition Desktop serves a kit editor: printing, commands before a document closes, signing, mail, scanning, conversion, policy, fallbacks.
read-when: You use a host action (print, sign, mail, scan) from a kit editor, or implement one in Kition Desktop or the development host.
deeper: ../reference/ui-protocol.md
---

# `KitHostActions 1.0`: Kition Desktop's host actions

For integrators whose kits want what a web editor cannot do itself and a
desktop host can: print to a printer the person chooses in the kit's own print
dialog, run a command before a document closes, sign with the system's
identities, send a file by mail, scan pages, get PDFs of files other kits
make, and read an administrator's defaults. Kition Desktop serves them; a
browser and other hosts do not, and a kit falls back (section 6).

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be read as
described in RFC 2119.

| | |
| --- | --- |
| Status | Specified in edition 2026.11. Served by Kition Desktop (`kition` `src/features/kits/kition/kitHostActions.ts`; native side `src-tauri/src/{printing,signing,mail,scanning,policy}.rs`). The kit side is `connectHost().hostActions` in `@kition/base/editor`; `@kition/base/dev-host` offers them as a browser can, or scripted for tests (section 8) |
| Binding | [Kit UI protocol](../reference/ui-protocol.md) section 7j: `host/action` `{ id, params }`, each action listed as the capability `action:<id>`. No new method: a kit reaches them through today's `@kition/sdk` |
| Related | [`KitFiles 1.2`](files.md) FA11 (`files/print`, the fallback for printing; its printer rule names HA5), FA19 (`files/openDocument`, to open a converted PDF) |
| Host side | HA1 to HA15 below |

These are **Kition platform requests**, not KHP: a kit stays offline and
self-contained (UI-K1), so anything that needs the person's machine goes to
the host.

## 1. Rules for every action

- **HA1 Listing.** A host lists each action it serves as `action:<id>` in
  `ui/initialize`'s `capabilities`. A kit offers the control for an action
  only when the host lists it, and sends `host/action` for no other id; a
  host refuses an id it does not list with `not-allowed`. None is offered to
  a preview.
- **HA2 Gestures.** Every action but `document.beforeClose` and
  `policy.preferences` is sent from a person's gesture in the kit (a click or
  a key handler: the print dialog's Print button, a Sign command). A host
  MAY refuse one with no transient user activation (`no-gesture`); in
  Kition Desktop a click or key in the kit's frame gives Kition's page the
  activation. A kit that did slow work since the gesture (composing a large
  PDF) asks again from a new gesture when refused.
- **HA3 Answers and refusals.** Every answer carries `done` (whether the host
  did it) and the action's own fields beside it; it MAY carry `message`, a
  short text the kit MAY show. A refusal is `-32000` with `error.data.reason`
  one of `not-allowed` (malformed params, or a value the system does not
  offer), `no-gesture` (HA2), `not-found` (no such printer, identity or
  scanner), or `failed` (the system's error, in plain words, naming no path).
  `bytes` are `ArrayBuffer`s, transferred.
- **HA4 The host checks.** A host checks every value against what the system
  offers before it reaches the system (a paper the printer has, a digest of
  the hash's length), and passes none of the kit's text to a shell.

| Action | Params | Answer | Offered when (Kition Desktop) | Gesture |
| --- | --- | --- | --- | --- |
| `print.printers` | `{}` | `{ done, printers: [{ id, name, default }] }` | The desktop shell, and the kit's manifest sets `files.print` (K15) | Yes |
| `print.options` | `{ printer }` | `{ done, options: { papers: [{ id, name }], trays: [{ id, name }], duplex: ["none", "long-edge", "short-edge"], color, defaults: { paper, tray, duplex, grayscale } } }` | As above | Yes |
| `print.submit` | `{ bytes, printer, title?, copies? (1-999), collate?, pages? ("1-3,5"), paper?, tray?, duplex?, grayscale?, orientation? ("portrait", "landscape") }` | `{ done, job }` (`job` the system's id, or `null`) | As above | Yes |
| `document.beforeClose` | `{ command, params? }`, or `{ command: null }` to withdraw | `{ done }` | A frame that saves its document (not read-only, not a document not saved yet) | No |
| `sign.identities` | `{}` | `{ done, identities: [{ id, name, certificate, chain: [] }] }` (DER bytes) | The desktop shell | Yes |
| `sign.digest` | `{ identity, digest, hash ("sha256", "sha384", "sha512"), purpose? }` | `{ done: true, signature, scheme ("rsa-pkcs1v15", "ecdsa"), encoding ("der", "p1363") }`, or `{ done: false }` when the person declined | The desktop shell | Yes, and the host's own confirmation |
| `mail.send` | `{ bytes, name, subject?, to?: [] }` | `{ done }` (the message opened) | The desktop shell | Yes |
| `scan.scanners` | `{}` | `{ done, scanners: [{ id, name, sources }] }` | The desktop shell | Yes |
| `scan.acquire` | `{ scanner?, source? ("flatbed", "feeder"), color? ("color", "gray", "bw"), resolution? (50-1200) }` | `{ done, images: [{ name, mime, bytes }] }` (`done: false` when nothing was scanned) | The desktop shell | Yes |
| `convert.toPdf` | `{ multiple? }` | `{ done, files: [{ name, bytes }] }` (`done: false` when the person chose nothing) | Another kit of this build exports PDF | Yes |
| `policy.preferences` | `{}` | `{ done, preferences: {}, locked: [] }` | The desktop shell | No |

## 2. Printing

- **HA5 Printers and their options.** `print.printers` answers the printers
  the system knows: an `id` the kit passes back, a display `name` (untrusted
  text), and which is the system's default. `print.options` answers what one
  printer offers, for the kit's dialog: its papers and trays (each `{ id,
  name }`), its two-sided modes, `color` (it prints in colour, so grayscale
  is a choice), and its defaults (`paper` and `tray` may be `null`). A host
  answers them only to a kit whose manifest sets `files.print` (K15), only
  from a gesture (HA2), and only to fill the person's own print dialog;
  this is the one exception [`KitFiles 1.2`](files.md) FA11 makes to "no
  printer names" (section 9).
- **HA6 A job.** The kit composes the PDF it prints (page range, n-up, page
  setup, annotations, as the person chose) and sends it with the settings
  in `print.submit`; the host prints it on that printer without the
  system's dialog. `pages` are 1-based ranges (`1-3,5`); `paper`, `tray`
  and `duplex` are ids `print.options` answered; anything the printer does
  not offer is refused `not-allowed` (HA4). Choosing a tray by page size is
  one job per size. A kit MUST NOT submit without the person pressing Print
  in its dialog.
- **HA7 Fallback.** Without the three print actions (a browser, another
  host, a desktop without them), the kit's Print opens the system's print
  dialog through `files/print` (FA11, capability `print`) with the same PDF.
  A kit offers its own dialog's printer list only with all three.
- Kition Desktop prints through CUPS on macOS and Linux and Windows' own PDF
  renderer on Windows (`kition` `docs/kits.md`, "Kition Desktop host
  actions"). A "print to PDF" printer and PostScript to PDF are system
  drivers an installer would add; no host action installs one.

## 3. Before a document closes

- **HA8** `document.beforeClose` names one of the kit's own commands (and
  its params) for the host to run before the document closes: a PDF kit's
  "remove hidden information" when the person's preference says so. The
  host runs it as its own change on the person's behalf (`ai/run` with
  `origin: "system"`, no undo step), then saves, before the tab closes and
  before the window closes, quits or reloads; not when the person chose
  Don't save. A failure, or no answer within a minute, keeps the document
  open once and says why; closing again closes it as it is. One command per
  document: a later request replaces it, `{ command: null }` withdraws it.
  The kit sends it when the preference changes (and once it opened the
  document), so it needs no gesture. A host refuses a command it cannot
  name (`not-allowed`); a frame that does not save (read-only, or a
  document not saved yet) is not offered the action.

## 4. Signing

- **HA9 Identities.** `sign.identities` answers the identities the system
  holds (the macOS keychain, the Windows certificate store, smart cards and
  tokens the system knows included): an `id` to sign with, a display
  `name`, the certificate and its chain as DER bytes. A host answers no
  private key, PIN, or path.
- **HA10 A digest.** The kit builds the signature (CMS) itself around a
  digest it computed; `sign.digest` signs only that digest (its length MUST
  match `hash`, else `not-allowed`). The host MUST first ask the person in
  its own native dialog, which the kit cannot answer or draw over, naming
  the identity and the kit's `purpose` (untrusted text, shown as the kit's
  words); `{ done: false }` when they declined. The private key never
  leaves the store. `scheme` is `rsa-pkcs1v15` or `ecdsa`; an ECDSA
  signature in `p1363` is `r || s`, which the kit encodes as DER for CMS.
- Without them (a browser, Linux), the kit signs with a `.p12` file the
  person picks. Raw PKCS#11 modules (a token the system does not know) are
  not served.

## 5. Mail, scanning, conversion, policy

- **HA11 Mail.** `mail.send` opens a new message in the person's own mail
  app with the bytes attached as `name` (sanitised as FA15 says), `subject`
  and `to` filled in; the person addresses and sends it, and nothing is
  sent on the kit's say. `done` says the message opened. The kit makes and
  cleans the bytes it attaches (a PDF kit removes hidden information first
  when the person asked).
- **HA12 Scanning.** `scan.scanners` lists the scanners the system reaches
  and their paper sources; `scan.acquire` scans with the settings given
  (or the system's own scan dialog where that is how the platform scans)
  and answers the pages as images the kit inserts. A resolution outside 50
  to 1200, or a source or colour mode not listed, is ignored or refused.
- **HA13 PDFs of other kits' files.** `convert.toPdf` shows the host's own
  picker of files other kits of the build make PDFs of (a Word file when
  the build has a kit that edits Word files and exports PDF), converts each
  with that kit's engine (its manifest's `agent.export`), and answers the
  PDFs' names and bytes. The host names no kit, and the kit never sees a
  path (FA-P2). The kit inserts the PDFs, or opens them with
  `files/openDocument` (FA19).
- **HA14 Policy.** `policy.preferences` answers the calling kit's entry of
  the administrator's policy file (`preferences`: plain values by the kit's
  own preference names; `locked`: the names the person may not change). The
  kit applies them as its defaults and does not let the person change a
  locked one. A host without a policy answers both empty. Only an
  administrator writes the file; a kit cannot write it.

## 6. Fallbacks

A kit works in every host: what a host does not list, the kit does another
way or does not offer.

| Without | The kit |
| --- | --- |
| `print.printers`, `print.options`, `print.submit` | Prints the same PDF through the system's print dialog (`files/print`, FA11); without `print` either, hides Print |
| `document.beforeClose` | Runs the command at Save itself when the person asked for it then, or tells the person it runs only when they choose it |
| `sign.identities`, `sign.digest` | Signs with a `.p12` file the person picks (`files/pick`) and the password they type |
| `mail.send` | Offers a `mailto:` link without the file, or Save a Copy to attach it themselves |
| `scan.scanners`, `scan.acquire` | Offers "insert pages from images" (`files/pick`) |
| `convert.toPdf` | Inserts PDFs only |
| `policy.preferences` | Uses its own defaults |

## 7. The kit side: `connectHost().hostActions`

`@kition/base/editor`'s host connection carries `hostActions`, beside
`kitFiles`. Each helper checks the capability first: for an action the host
does not list it throws `KitHostActionUnavailable` (test it with
`isHostActionUnavailable(error)`) without asking, so the kit falls back;
`policy()` answers `{ preferences: {}, locked: [] }` instead. A host's
refusal is a `KitRpcError` whose reason `hostRequestErrorReason(error)`
reads. Answers are checked (malformed entries are dropped; a malformed
answer is an error), and bytes go and come as `Uint8Array`s.

| Member | Action |
| --- | --- |
| `has(id)`; `canPrint`, `canBeforeClose`, `canSign`, `canMail`, `canScan`, `canConvertToPdf` | The capabilities (`canPrint`: all three print actions; `canSign`, `canScan`: both of theirs) |
| `printers()` | `print.printers` |
| `printerOptions(printer)` | `print.options` |
| `submitPrint({ bytes, printer, …settings })` → `{ job }` | `print.submit` |
| `beforeClose(command, params?)`; `beforeClose(null)` | `document.beforeClose` |
| `signIdentities()` | `sign.identities` |
| `signDigest({ identity, digest, hash, purpose? })` → signature, or `null` when declined | `sign.digest` |
| `mail({ bytes, name, subject?, to? })` → opened | `mail.send` |
| `scanners()`; `scan({ scanner?, source?, color?, resolution? })` → images | `scan.scanners`, `scan.acquire` |
| `convertToPdf({ multiple? })` → `[{ name, bytes }]` | `convert.toPdf` |
| `policy()` → `{ preferences, locked }` | `policy.preferences` |

`@kition/sdk/protocol` types the wire (`KITION_HOST_ACTIONS`,
`KitionHostActionId`, and `KitionHostActions`, each id's params and answer),
which `@kition/sdk/host` re-exports for hosts; a host serves them through
`mountKit`'s `actions` handlers (one per id), which list the capabilities.

## 8. The development host

`@kition/base/dev-host` offers them as a browser can: only
`policy.preferences`, answering empty, or the `policy` the page gives
(`startDevHost({ policy: { preferences, locked } })`), so a kit's dev page
shows every fallback of section 6. For a kit's flow tests, `hostActions:
true` (or `?host-actions=1`, or `?host-actions=print.printers,print.options,print.submit`)
offers the others too, answered from `scriptHostAction(id, …answers)` (an
answer, `{ refuse: reason }`, or a function of the params), else as a
desktop with one printer and no identities or scanners would: a
**Development printer** (`dev-printer`, A4 and Letter) whose jobs it records
in `printJobs`, mail it records in `mails`, `document.beforeClose` kept in
`beforeClose`, no identities (`sign.digest` is `not-found`), no scanners,
nothing converted. `hostActionRequests` keeps every request.

## 9. Security and privacy

- **Printer names (FA11).** A printer's name and settings say something
  about the person's machine and network, which is why `files/print`
  answers nothing but `printed`. Kition answers them only to a kit whose
  manifest asks to print (`files.print`, which the person sees before
  installing a plugin kit), only from a gesture, and only through
  `print.printers` and `print.options`, for the print dialog the person
  opened; a kit MUST NOT store them in a document, send them anywhere, or
  use them for anything but that dialog and its job. A host MAY answer
  fewer printers than it has (the ones the person allowed).
- **Signing.** The host's own confirmation (HA10) is what keeps a kit from
  signing in the person's name: a kit cannot skip, answer, or cover it. Only
  digests are signed; no key, PIN, or path reaches the kit.
- **Nothing in the person's name.** Mail opens a message the person sends
  (HA11); a print job runs only from the kit's Print button (HA6); a
  before-close command runs only the kit's own command on its own document
  (HA8).
- **Untrusted text.** Printer, identity, scanner, and file names, and a
  kit's `purpose`, are untrusted text; a harness MUST NOT treat them as
  instructions.
- **HA15 No ambient use.** A kit sends no action in the background on open
  except `document.beforeClose` and `policy.preferences` (HA2), and keeps
  nothing it was answered beyond the session but what the person put in
  the document.

## 10. Conformance

| Who | Test |
| --- | --- |
| Kits | A flow test through `@kition/base/dev-host`: without `hostActions` every feature falls back (section 6); with them scripted, the kit's print dialog lists the development printer and submits a job with the person's settings (`printJobs`), and a refusal is shown to the person |
| Hosts | HA1 to HA15 in Chromium and WebKit: an unlisted id refused `not-allowed`; print actions offered only with `files.print`; a gesture-less request refused `no-gesture`; a value the printer does not offer refused before it reaches the system; `sign.digest` answers only after the host's own confirmation |
