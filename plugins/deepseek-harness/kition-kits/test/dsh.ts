/**
 * What the plugin's DeepSeek Harness end-to-end tests share: the published dsh runtime, a profile
 * from its `web` template with the packed plugin installed, started under a HOME, a DSH_HOME and a
 * Kition home of their own (nothing of the person's is read or written), and a scripted model that
 * makes the tool calls a test asks for, so no model account is needed.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { assertServed, hermeticInstallEnv, writeNpmrc } from './registry.mjs'

export const here = path.dirname(fileURLToPath(import.meta.url))
export const plugin = path.resolve(here, '..')
export const repo = path.resolve(plugin, '../../..')
const manifest = JSON.parse(fs.readFileSync(path.join(plugin, 'package.json'), 'utf8')) as { version: string; dsh: { target: string } }

/**
 * The dsh launcher of the published runtime in test/e2e.sh's cache, installed there when missing.
 * It is installed as people install it, `npm install --global` (here with the cache as the prefix):
 * a dependency of a project folder instead gets copies of `@deepseek-ai/dsh-app-boot` nested under
 * `dsh` and `dsh-base` (npm 11), and DeepSeek Harness then refuses every settings write ("profile
 * reload requires the root Include entry": the copy that reloads the profile is not the one that
 * mounted it), which keeps its Preview Notice open.
 */
export function dshRuntime() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 9)) throw new Error(`DeepSeek Harness needs Node.js 24.9 or later; run the tests with it, not ${process.versions.node}`)
  const cache = process.env.DSH_KITS_CACHE || path.join(process.env.TMPDIR || '/tmp', 'dsh-kits-e2e')
  const windows = process.platform === 'win32'
  const bin = path.join(cache, windows ? 'dsh.cmd' : 'bin/dsh')
  const installed = path.join(cache, windows ? '' : 'lib', 'node_modules/@deepseek-ai/dsh/package.json')
  if (!fs.existsSync(bin) || !fs.existsSync(installed) || JSON.parse(fs.readFileSync(installed, 'utf8')).version !== manifest.dsh.target) {
    fs.mkdirSync(cache, { recursive: true })
    execFileSync('npm', ['install', '--global', '--prefix', cache, '--no-audit', '--no-fund', '--silent', `@deepseek-ai/dsh@${manifest.dsh.target}`], { cwd: cache, stdio: 'inherit' })
  }
  return bin
}

/**
 * The release's archives of this checkout, made as the release makes them (test/registry.mjs:
 * @kition/dsh-kits, @kition/cli, @kition/cli-<platform> carrying `kition`), served by a local
 * registry in a process of its own (the tests install synchronously), which `<base>/home/.npmrc`
 * names as the registry of every package (`isolated` makes the install read that file and no
 * other): `dsh plugin add` installs the plugin with its kition as it will from npm, and never the
 * published packages of the same version. Answers the plugin's archive, the registry's address,
 * the requests it served, and how to stop it.
 */
export async function kitionRegistry(base: string, kition: string) {
  const folder = path.join(base, 'registry')
  const child = spawn(process.execPath, [path.join(here, 'registry.mjs'), '--write', folder, kition], { stdio: ['ignore', 'pipe', 'pipe'] })
  const requests: string[] = []
  readline.createInterface({ input: child.stderr! }).on('line', (line) => {
    if (line.startsWith('served ')) requests.push(line.slice('served '.length))
    else process.stderr.write(`${line}\n`)
  })
  const url = await new Promise<string>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`the registry exited with status ${code}`)))
    readline.createInterface({ input: child.stdout! }).once('line', (line) => resolve((JSON.parse(line) as { registry: string }).registry))
  })
  writeNpmrc(base, url)
  const archive = fs.readdirSync(folder).find((name) => name.startsWith('kition-dsh-kits-'))!
  return { archive: path.join(folder, archive), url, requests, stop: () => child.kill() }
}

/**
 * The plugin's own kition as the install of `profile` (under `base`) brought it: the local
 * registry served @kition/cli and this platform's package (nothing came from a cache or another
 * registry), the executable is byte for byte `kition`, the one packed, and it has the gateway
 * command. Throws saying which does not hold.
 */
export async function checkOwnKition(base: string, profile: string, kition: string, requests: string[] | (() => string[])) {
  const key = `${process.platform}-${process.arch}`
  // The registry runs in a process of its own and reports what it served on its standard error,
  // which this process reads only once its event loop runs again (the install was synchronous).
  const served = () => (typeof requests === 'function' ? requests() : requests)
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100))) {
    try {
      assertServed(served(), ['@kition/cli', `@kition/cli-${key}`])
      break
    } catch {}
  }
  assertServed(served(), ['@kition/cli', `@kition/cli-${key}`])
  const own = path.join(base, 'dsh/profiles', profile, 'node_modules', `@kition/cli-${key}`, 'bin', process.platform === 'win32' ? 'kition.exe' : 'kition')
  if (!fs.existsSync(own)) throw new Error(`the install brought no kition of the plugin's own (${own})`)
  const digest = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  if (digest(own) !== digest(kition)) throw new Error(`the plugin's own kition ${own} (sha256 ${digest(own)}) is not the one packed, ${kition} (sha256 ${digest(kition)})`)
  const help = spawnSync(own, ['gateway', '--help'], { encoding: 'utf8' })
  if (help.status !== 0 || !/kition gateway/.test(`${help.stdout}${help.stderr}`)) throw new Error(`${own} gateway --help exited with status ${help.status}: ${help.stderr}`)
  return own
}

/** `PATH` without any folder that holds a kition: what the plugin runs must be its own. */
export function pathWithoutKition(PATH = process.env.PATH ?? '') {
  return PATH.split(path.delimiter)
    .filter((dir) => dir && !fs.existsSync(path.join(dir, process.platform === 'win32' ? 'kition.exe' : 'kition')))
    .join(path.delimiter)
}

/** The kition `gateway` processes running from a node_modules under `folder`: the plugin's own. */
export function bundledGateways(folder: string) {
  return execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(`${folder}`) && /node_modules\/@kition\/cli-[a-z0-9-]+\/bin\/kition gateway /.test(line))
}

/** The plugin packed as it is published (npm pack), in `folder`. */
export function pack(folder: string) {
  execFileSync('npm', ['pack', plugin, '--pack-destination', folder], { stdio: 'pipe' })
  return path.join(folder, `kition-dsh-kits-${manifest.version}.tgz`)
}

export type Step = { tool: string; arguments: Record<string, unknown> } | { say: string }

/**
 * An OpenAI Chat Completions model on 127.0.0.1 that answers the person's message naming
 * `<message>` with `script[<message>]`'s steps in turn: each tool call once its previous result came back, then the text. A request
 * without tools (a session title) gets a plain answer. Every request it got is in `requests`.
 */
export async function scriptedModel(script: Record<string, Step[]>) {
  const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = []
  const chunk = (delta: unknown, finish: string | null = null) => ({ id: 'c1', object: 'chat.completion.chunk', model: 'scripted', choices: [{ index: 0, delta, finish_reason: finish }] })
  const text = (content: unknown) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? '').join('') : JSON.stringify(content))
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (data) => (body += data))
    request.on('end', () => {
      if (request.method === 'GET') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'scripted', object: 'model' }] }))
      const asked = JSON.parse(body)
      requests.push(asked)
      // The person's last message that names a script (DeepSeek Harness adds reminders as user messages after it).
      const messages: Array<{ role: string; content: unknown }> = asked.messages ?? []
      let at = messages.length - 1
      while (at >= 0 && !(messages[at].role === 'user' && Object.keys(script).some((name) => text(messages[at].content).includes(name)))) at--
      const key = at >= 0 ? Object.keys(script).find((name) => text(messages[at].content).includes(name)) : undefined
      const done = messages.slice(at + 1).filter((message) => message.role === 'tool').length
      let chunks
      const steps = key ? script[key] : []
      const step = steps.filter((item) => 'tool' in item)[done] as { tool: string; arguments: Record<string, unknown> } | undefined
      if (!asked.tools?.length) chunks = [chunk({ role: 'assistant', content: 'Kition' }), chunk({}, 'stop')]
      else if (step) chunks = [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${done}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.arguments) } }] }), chunk({}, 'tool_calls')]
      else chunks = [chunk({ role: 'assistant', content: (steps.find((item) => 'say' in item) as { say: string } | undefined)?.say ?? 'Done.' }), chunk({}, 'stop')]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const item of chunks) response.write(`data: ${JSON.stringify(item)}\n\n`)
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, requests, stop: () => server.close() }
}

export type Dsh = { url: string; origin: string; process: ChildProcess; output: string[]; stop: () => Promise<void> }

/**
 * The environment of a process of the test: its own homes, no proxy (loopback must not go through
 * one), and no npm or pnpm setting of the runner's (`hermeticInstallEnv`: an install reads
 * `<base>/home/.npmrc` only, which `kitionRegistry` writes, and its own cache and store).
 */
export function isolated(base: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...hermeticInstallEnv(base), CFFIXED_USER_HOME: path.join(base, 'home'), DSH_HOME: path.join(base, 'dsh'), KITION_HOME: path.join(base, 'kition'), ...extra }
  for (const key of Object.keys(env)) if (/_proxy$/i.test(key) || key.startsWith('KITION_KIT_') || key === 'KITION_KITS_MCP') delete env[key]
  return env
}

/** A profile `profile` from the `web` template with the plugin archive `archive` installed. */
export function installProfile(dsh: string, env: NodeJS.ProcessEnv, profile: string, archive: string) {
  const cwd = env.HOME!
  execFileSync(dsh, ['--profile', profile, '--from-default-profile', 'web', '--dump-config'], { env, cwd, stdio: 'pipe' })
  execFileSync(dsh, ['plugin', '--profile', profile, 'add', archive], { env, cwd, stdio: 'pipe' })
  return execFileSync(dsh, ['--profile', profile, '--dump-config'], { env, cwd, encoding: 'utf8' })
}

/** `dsh --profile <profile>` serving its web UI on a free port, once it prints its address. */
export async function startWeb(dsh: string, env: NodeJS.ProcessEnv, profile: string, patches: string[] = []): Promise<Dsh> {
  const child = spawn(dsh, ['--profile', profile, ...patches.flatMap((file) => ['--patch', file]), '--no-open', '--port', '0'], { env, cwd: env.HOME, stdio: ['ignore', 'pipe', 'pipe'] })
  const output: string[] = []
  readline.createInterface({ input: child.stderr! }).on('line', (line) => output.push(line))
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`dsh printed no address: ${output.join('\n')}`)), 120_000)
    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      output.push(line)
      const found = /dsh web: (http\S+)/.exec(line)
      if (found) {
        clearTimeout(timer)
        resolve(found[1])
      }
    })
    child.once('exit', (code) => reject(new Error(`dsh exited ${code}: ${output.join('\n')}`)))
  })
  return {
    url,
    origin: new URL(url).origin,
    process: child,
    output,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve()
        child.once('exit', () => resolve())
        child.kill('SIGTERM')
      }),
  }
}

/** A fresh base folder under the system's temporary folder. */
export const scratch = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `kition-dsh-${name}-`)))
