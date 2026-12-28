#!/usr/bin/env node
// Opens the kits of a kit index with the command line and the SDK that people have now, before that
// index reaches them. A kit is released without the SDK, so its newest version meets a `kition` and an
// embed that were published earlier (docs/sdk/distribution.md, "The kit index"). For each kit the index
// names, the published packages, installed in a folder of their own:
//
// - `kition kit install` installs its newest version for this platform from the index;
// - `kition mcp` creates a document with the kit (`<kit>_create`) and reads it (`<kit>_inspect`);
// - `@kition/sdk/embed` opens that document in the kit's editor (`kition kit export`) in Chromium, the
//   editor gets ready, an agent reads the document through `agentPort`, and the page throws nothing.
//
//   node tools/check-released-sdk.mjs --index <kits-index.json> [--previous <kits-index.json>] [--kits <kit,...>]
//     [--version <version>]
//
// --previous  only the kits whose newest version that index does not have (default: every kit)
// --kits      only those
// --version   the published @kition/cli and @kition/sdk (default: latest)
//
// Prints a line for each kit and exits 1 when one of them fails. It publishes nothing.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareVersions } from './kits-index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const flag = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const kitsOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).kits
const index = flag('--index') && path.resolve(flag('--index'))
if (!index) {
  console.error('usage: node tools/check-released-sdk.mjs --index <kits-index.json> [--previous <kits-index.json>] [--kits <kit,...>] [--version <version>]')
  process.exit(2)
}
const listed = kitsOf(index)
const previous = flag('--previous') ? kitsOf(flag('--previous')) : {}
const newest = (kit) => Object.keys(listed[kit].versions).sort(compareVersions).at(-1)
const kits = flag('--kits')?.split(',') ?? Object.keys(listed).filter((kit) => !previous[kit]?.versions[newest(kit)])
for (const kit of kits) if (!listed[kit]) { console.error(`the index has no kit ${kit}`); process.exit(2) }
if (!kits.length) { console.log('check-released-sdk: no kit has a new version'); process.exit(0) }

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'released-sdk-'))
const at = (...parts) => path.join(work, ...parts)
for (const dir of ['home', 'workspace', 'www']) fs.mkdirSync(at(dir))
fs.writeFileSync(at('package.json'), '{ "name": "released-sdk", "private": true }\n')
const env = { ...process.env, KITION_HOME: at('home') }
const run = (command, args) => execFileSync(command, args, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 })
const kition = at('node_modules/.bin/kition')
const failures = new Map()
const fail = (kit, what) => failures.set(kit, [...(failures.get(kit) ?? []), what])
const within = (promise, seconds, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${seconds} s`)), seconds * 1000).unref())])

/** The published `kition mcp` over the workspace: `call(tool, arguments)` answers a tool's structured content. */
function agent() {
  const child = spawn(kition, ['mcp', '--workspace', at('workspace'), '--index', index, '--no-install'], { cwd: work, env, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  let text = ''
  let id = 0
  child.stdout.on('data', (chunk) => {
    text += chunk
    for (let end; (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
      const message = JSON.parse(text.slice(0, end))
      waiting.get(message.id)?.(message)
    }
  })
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const request = (method, params) => within(new Promise((resolve) => { waiting.set(++id, resolve); send({ id, method, params }) }), 120, method)
  return {
    async start() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-released-sdk', version: '0' } })
      send({ method: 'notifications/initialized' })
    },
    call: async (name, args) => answered(name, await request('tools/call', { name, arguments: args })),
    stop: () => child.kill(),
  }
}

/** A tool's structured content; throws what it refused. */
function answered(name, { result, error }) {
  const content = result?.structuredContent
  if (error || result?.isError || content?.error) throw new Error(`${name}: ${JSON.stringify(error ?? content?.error ?? result.content).slice(0, 600)}`)
  return content
}

const TYPES = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
/** Serves the exported kits at `/`, and the published embed at `/sdk/`. */
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  if (pathname === '/host') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>host</title><body style="margin:0;height:100vh"></body>')
  const [base, relative] = pathname.startsWith('/sdk/') ? [at('node_modules/@kition/sdk/dist/standalone'), pathname.slice(5)] : [at('www'), pathname.slice(1)]
  let file = path.join(base, decodeURIComponent(relative))
  if (!file.startsWith(base + path.sep)) return response.writeHead(404).end()
  if (file.endsWith(path.sep)) file += 'index.html'
  fs.readFile(file, (error, bytes) => error ? response.writeHead(404).end() : response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(bytes))
})

try {
  const version = flag('--version') ?? 'latest'
  const { devDependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  run('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock', `@kition/cli@${version}`, `@kition/sdk@${version}`, `playwright@${devDependencies['@playwright/test']}`])
  run(at('node_modules/.bin/playwright'), ['install', ...(process.env.CI && process.platform === 'linux' ? ['--with-deps'] : []), 'chromium'])
  console.log(`${run(kition, ['--version']).trim()}, @kition/sdk ${JSON.parse(fs.readFileSync(at('node_modules/@kition/sdk/package.json'), 'utf8')).version}`)
  run(kition, ['kit', 'install', ...kits, '--index', index])
  run(kition, ['kit', 'export', ...kits, '--out', at('www'), '--index', index])
  const manifests = new Map(kits.map((kit) => [kit, JSON.parse(fs.readFileSync(at('www', `${kit}-ui`, 'kit.json'), 'utf8'))]))
  const fileOf = (kit) => `New ${kit}.${manifests.get(kit).creates[0].extension}`

  const mcp = agent()
  await mcp.start()
  for (const kit of kits) {
    try {
      await mcp.call(`${kit}_create`, { path: fileOf(kit) })
      await mcp.call(`${kit}_inspect`, { path: fileOf(kit), preview: false })
    } catch (error) { fail(kit, `kition mcp: ${error.message}`) }
  }
  mcp.stop()

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const { chromium } = createRequire(at('package.json'))('playwright')
  const browser = await chromium.launch()
  for (const kit of kits.filter((kit) => fs.existsSync(at('workspace', fileOf(kit))))) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const thrown = []
    page.on('pageerror', (error) => thrown.push(error.message))
    try {
      await page.goto(`${origin}/host`)
      const answer = await within(page.evaluate(async ({ kit, id, name, bytes }) => {
        const { KitionEmbed } = await import('/sdk/index.js')
        const file = Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0))
        const editor = await KitionEmbed.mount(document.body, {
          kit: { id, url: `${location.origin}/${kit}-ui/` },
          file: { id: name, name },
          storage: { read: async () => ({ bytes: file.slice(), version: '1' }), stamp: async () => '1', write: async () => ({ version: '2' }) },
        })
        await editor.ready()
        return editor.agentPort({ principal: 'agent:check' }).handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: `${kit}_inspect`, arguments: { path: name, preview: false } } })
      }, { kit, id: manifests.get(kit).id, name: fileOf(kit), bytes: fs.readFileSync(at('workspace', fileOf(kit))).toString('base64') }), 90, 'the editor')
      answered(`${kit}_inspect`, answer)
      if (thrown.length) throw new Error(`the page threw ${thrown.slice(0, 3).join('; ')}`)
    } catch (error) { fail(kit, `@kition/sdk/embed: ${error.message.split('\n')[0]}`) }
    await page.close()
  }
  await browser.close()
  for (const kit of kits) console.log(`${failures.has(kit) ? 'FAIL' : 'PASS'} ${kit} ${manifests.get(kit).version}${failures.has(kit) ? `\n  ${failures.get(kit).join('\n  ')}` : ''}`)
} finally {
  server.close()
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
console.log(`check-released-sdk: ${kits.length - failures.size} of ${kits.length} kits open with the released command line and SDK`)
process.exit(failures.size ? 1 : 0)
