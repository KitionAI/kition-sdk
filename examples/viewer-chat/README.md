# Viewer with an assistant

A page an OA or CRM system could have: attachments on the left, the chosen one open read-only in
`KitionViewer` in the middle (no toolbar), and a chat on the right whose assistant reads the open
document through the viewer's agent port and cannot change it ([docs/sdk/viewer.md](../../docs/sdk/viewer.md)).

```sh
pnpm example:viewer        # builds @kition/sdk/embed, then serves http://127.0.0.1:5330/
pnpm test:viewer:e2e       # the end-to-end test, in Chromium
```

Select **Restricted preview** to remount the attachment with a reader watermark and withhold
download, export, print and copy. The assistant can still read the open file. The page also
hides its fallback download for unsupported files. The example checks the settings sent to
the installed kit. Rendering the mark and enforcing the in-frame controls require a kit built
with the updated shared shell.

The kit packages come from `KITION_KITS_DIR`, by default the sibling Kition checkout's
`public/kits` (`<kit>-ui/` folders). Without it, fetch the five this page opens from npm:

```sh
node examples/viewer-chat/fetch-kits.mjs ~/kition-kits && export KITION_KITS_DIR=~/kition-kits
```

| File | What it is |
| --- | --- |
| `serve.mjs` | The page (Vite), the kit packages on their own origin (`../embed-app/kit-origin.mjs`), the files (`../embed-app/workspace.mjs`), the relay to the viewer's agent port (`../embed-app/agent-relay.mjs`), `/api/kits` (the kits found, with the extensions of their `kit.json`), and `POST /api/chat` |
| `src/main.ts` | The page: `KitionViewer.mount`, `relayAgentPort`, the download for a file no kit opens, and the chat |
| `assistant.mjs` | The assistant: the one place your model goes |
| `files/` | One each of `.docx`, `.xlsx`, `.pptx`, `.pdf` and `.md`, samples from [Kition Showcase](https://github.com/KitionAI/kition-showcase) (Apache-2.0), built with the kits' own commands. The server copies them to a temporary folder and adds a `Notes.txt` no kit opens |

## The assistant

By default it is a **Mock AI**: no key, no network, no model. It reads the open document with
`<prefix>_inspect` and `<prefix>_query` and answers with the passages that share the question's
words, an outline, or the counts the kit reports; asked to change the document, it passes the
request on as `<prefix>_run`, and the page shows the viewer's `read-only` refusal. The chat panel
says so under its **Mock AI** label.

To talk to a model instead, name an OpenAI-compatible chat-completions endpoint:

```sh
VIEWER_AI_URL=https://api.openai.com/v1/chat/completions VIEWER_AI_KEY=... VIEWER_AI_MODEL=... pnpm example:viewer
```

`modelAssistant` in `assistant.mjs` then runs a short tool loop over `fetch`, offering the model
the read tools (`_inspect`, `_query`, `_check`). When the viewer advertises a read-only `_run`,
the model can also discover commands with `_commands` and run them to read page text or cell values.

A real integrator authenticates both sides of the relay and relays only to the page of the person
who asked; this example trusts loopback.
