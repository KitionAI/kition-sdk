/**
 * The npm packages of kits built beside this checkout, and a registry on loopback that serves them
 * and can be slow or gone: `../kition-<kit>/web/dist` is the editor, and the program is
 * `target/release/kition-<kit>` or `target/debug/kition-<kit>` there, or the one in the folder
 * `GATEWAY_E2E_PROGRAMS`. The packages of the shared files their locks name are made from
 * kition-resources (`KITION_RESOURCES_DIR`, else the checkout beside).
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { repo } from './helpers'

const tool = (name: string) => import(path.join(repo, 'tools', name))

type Packed = { name: string; version: string; file: string; size: number; integrity: string }
type Asked = { path: string; status: number }

/** A registry of the packages added, by their tarballs' paths. */
export class Registry {
  asked: Asked[] = []
  online = true
  /** How long the package of a shared file takes to answer (milliseconds). */
  delay = 0
  url = ''
  private readonly server = http.createServer((request, response) => void this.answer(request, response))

  constructor(readonly files = new Map<string, Buffer>()) {}

  private async answer(request: http.IncomingMessage, response: http.ServerResponse) {
    const asked = { path: decodeURIComponent(request.url ?? '').slice(1), status: 0 }
    this.asked.push(asked)
    if (!this.online) return request.socket.destroy()
    if (this.delay && asked.path.includes('/resource-')) await new Promise((done) => setTimeout(done, this.delay))
    const bytes = this.files.get(asked.path)
    asked.status = bytes ? 200 : 404
    response.writeHead(asked.status, { 'content-length': bytes?.length ?? 0 }).end(bytes)
  }

  async start() {
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}/`
    return this
  }

  stop() {
    this.server.closeAllConnections()
    this.server.close()
  }

  /** The packages of shared files asked for since the request `from`, as `<package> <status>`. */
  resources(from = 0) {
    return this.asked.slice(from).flatMap(({ path: at, status }) => (at.includes('/resource-') ? [`${at.split('/-/')[0]} ${status}`] : []))
  }
}

/** The program of `kit` built here; throws, saying what to build, when there is none. */
function programOf(kit: string) {
  const name = `kition-${kit}`
  const from = [process.env.GATEWAY_E2E_PROGRAMS, ...['release', 'debug'].map((profile) => path.join(repo, '..', name, 'target', profile))]
  const found = from.flatMap((folder) => (folder ? [path.join(folder, name)] : [])).find((file) => fs.existsSync(file))
  if (!found) throw new Error(`no ${name} in ${from.filter(Boolean).join(', ')}: build it (cargo build -p ${name}) or name its folder with GATEWAY_E2E_PROGRAMS`)
  return found
}

/**
 * Makes the packages of `kits` under `stage`: each at its own version and, asked for more versions,
 * at the ones after it, which hold the same build (its program starts only as its own version).
 * Answers them by their tarballs' paths, and the kit index that lists them.
 */
export async function packKits(stage: string, kits: Record<string, number>) {
  const { writeHeadless, writeUi, pack } = await tool('kit-npm-package.mjs')
  const { groupsOf, readGroup, writePackage } = await tool('resources.mjs')
  const { tarballPath } = await tool('kit-npm.mjs')
  const platform = `${process.platform}-${process.arch}`
  const files = new Map<string, Buffer>()
  const add = (packed: Packed) => {
    files.set(tarballPath(packed.name, packed.version), fs.readFileSync(packed.file))
    return { package: packed.name, size: packed.size, integrity: packed.integrity }
  }
  const index = { schemaVersion: 1, kits: {} as Record<string, { versions: Record<string, unknown> }> }
  for (const [kit, count] of Object.entries(kits)) {
    const from = path.join(repo, '..', `kition-${kit}`)
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'kit.json'), 'utf8'))
    const versions: Record<string, unknown> = {}
    const [, line, patch] = manifest.version.match(/^(.*\.)(\d+)$/)
    for (let later = 0; later < count; later += 1) {
      const version = `${line}${Number(patch) + later}`
      const kitJson = JSON.stringify({ ...manifest, version })
      const [work, program, ui] = ['.', 'program', `${kit}-ui`].map((name) => path.join(stage, `${kit}-${version}`, name))
      fs.mkdirSync(program, { recursive: true })
      fs.copyFileSync(programOf(kit), path.join(program, `kition-${kit}`))
      fs.writeFileSync(path.join(program, 'kit.json'), kitJson)
      fs.cpSync(path.join(from, 'web/dist'), ui, { recursive: true })
      fs.writeFileSync(path.join(ui, 'kit.json'), kitJson)
      const packed = (folder: string) => add(pack({ folder, out: path.join(work, 'tgz') }))
      versions[version] = {
        protocol: manifest.headless.protocol,
        platforms: { [platform]: packed(writeHeadless({ dir: program, platform, out: work, agent: from })) },
        ui: packed(writeUi({ from: ui, out: path.join(work, 'editor') })),
      }
    }
    const extensions = manifest.formats.flatMap((format: { role: string; extensions: string[] }) => (format.role === 'edit' ? format.extensions : []))
    index.kits[kit] = { id: manifest.id, name: manifest.name, extensions, views: [], versions } as (typeof index.kits)[string]
    for (const { group } of groupsOf(manifest)) add(pack({ folder: writePackage(readGroup(group, { repo: from }), path.join(stage, 'resources')).folder, out: path.join(stage, 'tgz') }))
  }
  return { files, index }
}
