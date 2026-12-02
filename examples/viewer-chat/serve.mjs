#!/usr/bin/env node
/**
 * The viewer example's server: the page (Vite) on 127.0.0.1:VIEWER_APP_PORT (5330), the kit
 * packages on their own origin, 127.0.0.1:VIEWER_KITS_PORT (5331) (examples/embed-app/kit-origin.mjs),
 * and the page's endpoints:
 *
 *   /api/kits                [{ id, url, extensions }]: the kit packages found in the kits folder,
 *                            each with the extensions its kit.json `formats` lists
 *   /api/files/<name>        the files (examples/embed-app/workspace.mjs); the viewer only reads them
 *   /api/agent/<name>/...    the relay to the open viewer's agent port (examples/embed-app/agent-relay.mjs)
 *   POST /api/chat           { file, question } → { answer, by, mock, tools }: the assistant
 *                            (assistant.mjs) reads the open document through the relay and answers
 *
 * The files are files/ (one each of .docx, .xlsx, .pptx, .pdf and .md) and a Notes.txt no kit
 * opens, copied to a new temporary folder on every start (VIEWER_FOLDER keeps them elsewhere).
 * Build @kition/sdk/embed and @kition/sdk/script first (`pnpm example:viewer` does).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { connectHttp } from '../agent-mcp/mcp-client.mjs'
import { agentRelays } from '../embed-app/agent-relay.mjs'
import { kitsDir, pagePolicy, serveKits } from '../embed-app/kit-origin.mjs'
import { workspaceFiles } from '../embed-app/workspace.mjs'
import { createAssistant } from './assistant.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1'
const appPort = Number(process.env.VIEWER_APP_PORT || 5330)
const kitsPort = Number(process.env.VIEWER_KITS_PORT || 5331)
const appOrigin = `http://${host}:${appPort}`
const kitsOrigin = `http://${host}:${kitsPort}`

const folder = process.env.VIEWER_FOLDER ? path.resolve(process.env.VIEWER_FOLDER) : mkdtempSync(path.join(tmpdir(), 'kition-viewer-chat-'))
mkdirSync(folder, { recursive: true })
for (const name of readdirSync(path.join(here, 'files'))) {
  if (!existsSync(path.join(folder, name))) copyFileSync(path.join(here, 'files', name), path.join(folder, name))
}
// A file no kit opens: the page offers it as a download.
if (!existsSync(path.join(folder, 'Notes.txt'))) writeFileSync(path.join(folder, 'Notes.txt'), 'Plain text: no kit opens .txt files, so the page offers a download.\n')

/**
 * The kit packages in the kits folder, as the viewer's `kits`: each `<kit>-ui/` with its kit.json
 * id and the extensions of its `formats`, with their dot. An extension goes to the kit that edits
 * it before a kit that only views it (`.html` to HTML, not Doc), as `kition` picks kits.
 */
function kitRoutes() {
  const packages = []
  for (const entry of existsSync(kitsDir) ? readdirSync(kitsDir).sort() : []) {
    const manifest = path.join(kitsDir, entry, 'kit.json')
    if (!entry.endsWith('-ui') || !existsSync(manifest)) continue
    const kit = JSON.parse(readFileSync(manifest, 'utf8'))
    packages.push({ id: kit.id, url: `${kitsOrigin}/${entry}/`, formats: Array.isArray(kit.formats) ? kit.formats : [] })
  }
  const owner = new Map()
  for (const role of ['edit', 'view']) {
    for (const { id, formats } of packages) {
      for (const format of formats.filter((candidate) => candidate.role === role)) {
        for (const extension of format.extensions) if (!owner.has(`.${extension.toLowerCase()}`)) owner.set(`.${extension.toLowerCase()}`, id)
      }
    }
  }
  return packages
    .map(({ id, url }) => ({ id, url, extensions: [...owner].filter(([, kit]) => kit === id).map(([extension]) => extension) }))
    .filter((route) => route.extensions.length)
}

const assistant = createAssistant()

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
}

function send(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

/** POST /api/chat: the person's question about the open file in, the assistant's answer out. */
async function chat(request, response) {
  if (request.method === 'GET') return send(response, 200, { by: assistant.name, mock: assistant.mock })
  if (request.method !== 'POST') return send(response, 405, { error: 'method' })
  try {
    const { file, question } = (await readJson(request)) ?? {}
    if (typeof file !== 'string' || !file) return send(response, 400, { error: 'name the open file' })
    if (typeof question !== 'string' || !question.trim()) return send(response, 400, { error: 'ask a question' })
    // The assistant is an MCP client of the viewer open in the page, through the relay. A real
    // integrator relays only to the page of the person who asked; this example trusts loopback.
    const document = await connectHttp(`${appOrigin}/api/agent/${encodeURIComponent(file)}/mcp`, { timeoutMs: 60_000 })
    send(response, 200, await assistant.answer({ question: question.trim(), document, path: file }))
  } catch (error) {
    send(response, 502, { error: error instanceof Error ? error.message : String(error) })
  }
}

await serveKits({ host, port: kitsPort, appOrigin })
const app = await createServer({
  configFile: path.join(here, 'vite.config.ts'),
  plugins: [
    {
      name: 'viewer-chat',
      configureServer: (server) => {
        server.middlewares.use('/api/kits', (_request, response) => send(response, 200, kitRoutes()))
        server.middlewares.use('/api/files', workspaceFiles(folder))
        server.middlewares.use('/api/agent', agentRelays())
        server.middlewares.use('/api/chat', chat)
      },
    },
  ],
  server: { host, port: appPort, strictPort: true, headers: { 'content-security-policy': pagePolicy(kitsOrigin) } },
})
await app.listen()
console.log(`kit packages: ${kitsOrigin}/ (from ${kitsDir})`)
console.log(`viewer example: ${appOrigin}/ (files in ${folder}; assistant: ${assistant.name})`)
