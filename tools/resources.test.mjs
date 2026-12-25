// The files a kit brings that are not in its engine (tools/resources.mjs): the kit's lock, the
// folder that holds them by their content, their npm packages, and the kit's packages without them.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tarballPath } from './kit-npm.mjs'
import { writeHeadless, writeUi } from './kit-npm-package.mjs'
import { groupsIn, publish, unpublished, writePackage } from './publish-resources.mjs'
import { fetchResources, lockOf, nameOf, packageOf, readGroup, textOf, writeFolder } from './resources.mjs'

let dir
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'resources-')))
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

/** A folder of a group: its files, its licence's text and what its resource.json says. */
function group(root, name, files, { version = '1.0.0', id = 'OFL-1.1', text = 'OFL.txt', ...said } = {}) {
  for (const [file, bytes] of Object.entries(files)) write(path.join(root, name, file), bytes)
  write(path.join(root, name, 'resource.json'), JSON.stringify({ version, title: 'A face', authors: 'Those who drew it', source: 'https://example.com/face', ...said, license: { id, text } }))
}

/** A kit's repository beside a kition-resources, its lock written. */
function kit(resources) {
  const repo = path.join(dir, 'kition-note')
  const root = path.join(dir, 'kition-resources')
  group(root, 'fonts/plain', { 'Plain.ttf': 'a sans face', 'Plain-Bold.ttf': 'its bold', 'OFL.txt': 'terms', 'METADATA.pb': 'none of it' })
  group(root, 'fonts/book', { 'Book.otf': 'a serif face', LICENSE: 'apache' }, { id: 'Apache-2.0', text: 'LICENSE.txt' })
  write(path.join(repo, 'kit.json'), JSON.stringify({ id: 'kit.note', name: 'Note', version: '0.1.0', license: 'Apache-2.0', formats: [{ id: 'md', extensions: ['md'], role: 'edit' }], headless: { executable: 'kition-note', protocol: 'kition-kit/1' }, resources }))
  const lock = lockOf(repo)
  write(path.join(repo, 'resources.lock.json'), textOf(lock))
  return { repo, root, lock }
}

describe('a kit’s lock', () => {
  it('lists every file of the kit’s groups by its bytes, with its package, licence and when it is installed', () => {
    const { lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    expect(lock.files.map(({ path, install, from }) => [path, install, from])).toEqual([
      ['fonts/plain/Plain-Bold.ttf', 'kit', '@kition/resource-fonts-plain@1.0.0'],
      ['fonts/plain/Plain.ttf', 'kit', '@kition/resource-fonts-plain@1.0.0'],
      ['fonts/plain/OFL.txt', 'kit', '@kition/resource-fonts-plain@1.0.0'],
      ['fonts/book/Book.otf', 'use', '@kition/resource-fonts-book@1.0.0'],
      ['fonts/book/LICENSE.txt', 'use', '@kition/resource-fonts-book@1.0.0'],
    ])
    expect(lock.files[1]).toEqual({ path: 'fonts/plain/Plain.ttf', sha256: sha256('a sans face'), size: 11, install: 'kit', from: '@kition/resource-fonts-plain@1.0.0', license: { id: 'OFL-1.1', text: 'fonts/plain/OFL.txt' } })
    expect(packageOf('fonts/plain', '@kitionstage')).toBe('@kitionstage/resource-fonts-plain')
  })

  it('takes the files from the checkout KITION_RESOURCES_DIR names, else the one beside the kit', () => {
    const { repo, lock } = kit({ kit: ['fonts/plain'] })
    group(path.join(dir, 'other'), 'fonts/plain', { 'Plain.ttf': 'of another checkout', 'OFL.txt': 'terms' })
    vi.stubEnv('KITION_RESOURCES_DIR', path.join(dir, 'other'))
    expect(lockOf(repo).files.map((file) => file.sha256)).toEqual([sha256('of another checkout'), sha256('terms')])
    vi.stubEnv('KITION_RESOURCES_DIR', '')
    expect(lockOf(repo)).toEqual(lock)
  })

  it('refuses a group that is not whole: no kind, no licence, no text, no file, named twice', () => {
    const { repo, root } = kit({})
    const read = (name) => () => readGroup(name, root)
    expect(read('models/plain')).toThrow(/no kind of files models/)
    expect(read('fonts/../plain')).toThrow(/is no group/)
    expect(read('fonts/none')).toThrow(/no folder with a resource\.json/)
    group(root, 'fonts/free', { 'Free.ttf': 'x', 'OFL.txt': 'terms' }, { id: 'Proprietary' })
    expect(read('fonts/free')).toThrow(/its licence is "Proprietary"/)
    group(root, 'fonts/bare', { 'Bare.ttf': 'x' })
    expect(read('fonts/bare')).toThrow(/its licence's text "OFL\.txt" is not among/)
    group(root, 'fonts/empty', { 'OFL.txt': 'terms' })
    expect(read('fonts/empty')).toThrow(/no ttf, .* file/)
    group(root, 'fonts/loose', { 'Loose.ttf': 'x', 'OFL.txt': 'terms' }, { version: 'latest' })
    expect(read('fonts/loose')).toThrow(/is not <major>\.<minor>\.<patch>/)
    write(path.join(repo, 'kit.json'), JSON.stringify({ resources: { kit: ['fonts/plain'], use: ['fonts/plain'] } }))
    expect(() => lockOf(repo)).toThrow(/names fonts\/plain twice/)
  })

  it('refuses a group that does not say whose files they are', () => {
    const { repo, root } = kit({})
    const files = { 'Whose.ttf': 'x', 'OFL.txt': 'terms' }
    for (const [said, why] of [
      [{ title: undefined }, /has no title/],
      [{ authors: ' ' }, /has no authors/],
      [{ source: undefined }, /has no source/],
      [{ source: 'example.com/face' }, /source "example\.com\/face" is not an https address/],
      [{ changes: '' }, /has no changes/],
    ]) {
      group(root, 'fonts/whose', files, said)
      expect(() => readGroup('fonts/whose', root), JSON.stringify(said)).toThrow(why)
    }
  })
})

describe('the files themselves', () => {
  it('are written once each by their content, and refused when they are not the lock’s', () => {
    const { repo, root, lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const out = path.join(dir, 'public')
    expect(writeFolder(repo, out)).toBe(5)
    expect(fs.readFileSync(path.join(out, 'resources/fonts', `${sha256('a serif face')}.otf`), 'utf8')).toBe('a serif face')
    expect(fs.readdirSync(path.join(out, 'resources'))).toEqual(['fonts'])
    expect(fs.readdirSync(path.join(out, 'resources/fonts')).map((name) => `fonts/${name}`).sort()).toEqual(lock.files.map(nameOf).sort())
    expect(JSON.parse(fs.readFileSync(path.join(out, 'resources.lock.json'), 'utf8'))).toEqual(lock)
    write(path.join(root, 'fonts/book/Book.otf'), 'changed since')
    expect(() => writeFolder(repo, out)).toThrow(/fonts\/book\/Book\.otf is not the file/)
  })
})

describe('the npm packages of a repository’s groups', () => {
  const packagesOf = (root, scope) => new Map(groupsIn(root).map((read) => {
    const { name, version, folder } = writePackage(read, path.join(dir, 'packages'), scope)
    return [read.group, { name, version, folder, manifest: JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')), readme: fs.readFileSync(path.join(folder, 'README.md'), 'utf8') }]
  }))

  it('have the files at the paths the lock gives them', () => {
    const { root } = kit({ kit: ['fonts/book'] })
    const { name, version, folder, manifest } = packagesOf(root).get('fonts/book')
    expect([name, version, path.basename(folder)]).toEqual(['@kition/resource-fonts-book', '1.0.0', 'resource-fonts-book'])
    expect(fs.readFileSync(path.join(folder, 'fonts/book/Book.otf'), 'utf8')).toBe('a serif face')
    expect(fs.readFileSync(path.join(folder, 'fonts/book/LICENSE.txt'), 'utf8')).toBe('apache')
    expect(manifest).toMatchObject({ license: 'Apache-2.0', files: ['fonts'] })
  })

  it('are one for each folder of a kind, which has to be whole', () => {
    const { root } = kit({ kit: ['fonts/plain'] })
    group(root, 'instruments/bell', { 'bell.opus': 'a sound', 'bell.json': '[]', 'LICENSE.txt': 'free' }, { id: 'CC0-1.0', text: 'LICENSE.txt' })
    write(path.join(root, 'fonts/manifest.txt'), 'a list, no group')
    write(path.join(root, 'tools/bells/make.py'), 'of no kind')
    expect(groupsIn(root).map((read) => read.group)).toEqual(['fonts/book', 'fonts/plain', 'instruments/bell'])
    fs.mkdirSync(path.join(root, 'fonts/begun'))
    expect(() => groupsIn(root)).toThrow(/fonts\/begun: no folder with a resource\.json/)
  })

  it('say whose they are, where they come from, what was changed and where they are kept', () => {
    const { root } = kit({ kit: ['fonts/plain'] })
    group(root, 'fonts/regional', { 'Regional.otf': 'some bytes', 'OFL.txt': 'terms' }, { title: 'Regional', authors: 'A foundry', source: 'https://example.com/regional' })
    group(root, 'fonts/cut', { 'Cut.otf': 'half of it', 'OFL.txt': 'terms' }, { title: 'Cut', changes: 'half its characters were taken out.' })
    const theirs = packagesOf(root).get('fonts/regional')
    expect(theirs.manifest).toMatchObject({ author: { name: 'A foundry' }, repository: { type: 'git', url: 'git+https://github.com/KitionAI/kition-resources.git', directory: 'fonts/regional' } })
    for (const line of ['# @kition/resource-fonts-regional', 'Regional, for the kits', '**Authors:** A foundry', '**From:** https://example.com/regional', 'the files the authors published', 'OFL-1.1, in [fonts/regional/OFL.txt](fonts/regional/OFL.txt)', `| \`fonts/regional/Regional.otf\` | 1 KB | \`${sha256('some bytes')}\` |`, 'https://github.com/KitionAI/kition-resources/tree/main/fonts/regional']) expect(theirs.readme).toContain(line)
    const cut = packagesOf(root, '@kitionstage').get('fonts/cut')
    expect(cut.name).toBe('@kitionstage/resource-fonts-cut')
    expect(cut.readme).toContain('**Changed by Kition:** half its characters were taken out.')
  })

  /** An npm registry that keeps what `npm publish` sends it, and shows it once `shows` is true. */
  async function registry() {
    const store = new Map()
    const npm = { published: [], shows: true }
    const server = http.createServer((request, response) => {
      const url = decodeURIComponent(request.url.slice(1))
      const answer = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(body)
      if (request.method === 'PUT') {
        let body = ''
        request.on('data', (part) => (body += part)).on('end', () => {
          const { versions, _attachments } = JSON.parse(body)
          const [[version, manifest]] = Object.entries(versions)
          const id = `${manifest.name}@${version}`
          if (store.has(id)) return answer(403, JSON.stringify({ error: `You cannot publish over the previously published versions: ${version}.` }))
          store.set(id, { manifest, bytes: Buffer.from(Object.values(_attachments)[0].data, 'base64') })
          npm.published.push(id)
          answer(200, '{}')
        })
        return
      }
      const [, name, version, file] = /^(@[^/]+\/[^/]+)\/(?:-\/.*-(\d+\.\d+\.\d+)\.tgz|(.+))$/.exec(url) ?? []
      const found = npm.shows && store.get(`${name}@${version ?? file}`)
      if (!found) answer(404, '{}')
      else if (version) response.writeHead(200).end(found.bytes)
      else answer(200, JSON.stringify(found.manifest))
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    npm.address = `http://127.0.0.1:${server.address().port}/`
    npm.close = () => server.close()
    write(path.join(dir, 'npmrc'), `//127.0.0.1:${server.address().port}/:_authToken=none\n`)
    vi.stubEnv('npm_config_userconfig', path.join(dir, 'npmrc'))
    return npm
  }

  it('are published once: only what the registry lacks, and never other files under a version it has', async () => {
    const { root } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const npm = await registry()
    try {
      const run = async (options = {}) => (await publish(root, npm.address, { wait: { timeoutMs: 0 }, ...options })).map(({ name, version }) => `${name}@${version}`)
      const both = ['@kition/resource-fonts-book@1.0.0', '@kition/resource-fonts-plain@1.0.0']
      expect(await run({ dryRun: true })).toEqual(both)
      expect(npm.published).toEqual([])
      expect(await run()).toEqual(both)
      expect(npm.published).toEqual(both)
      expect(await run()).toEqual([])
      // What a kit's lock names is what the registry has now.
      const out = path.join(dir, 'fetched')
      expect(await fetchResources([lockOf(path.join(dir, 'kition-note'))], out, { from: [npm.address] })).toBe(5)

      group(root, 'fonts/fresh', { 'Fresh.ttf': 'new', 'OFL.txt': 'terms' })
      write(path.join(root, 'fonts/plain/Plain.ttf'), 'drawn again')
      await expect(run()).rejects.toThrow(/resource-fonts-plain@1\.0\.0 is on .* with other files than .*: raise the version/)
      expect(npm.published).toEqual(both)
      group(root, 'fonts/plain', { 'Plain.ttf': 'drawn again' }, { version: '1.0.1' })
      expect(await run()).toEqual(['@kition/resource-fonts-fresh@1.0.0', '@kition/resource-fonts-plain@1.0.1'])

      // npm has them and does not show them yet: publishing again is no failure, and neither is it done.
      npm.shows = false
      await expect(run()).rejects.toThrow(/is not visible on .* after 0 minutes/)
    } finally {
      npm.close()
    }
  }, 60_000)

  it('wait for a registry that lists a version and does not serve it yet, or cannot be asked', async () => {
    const { root } = kit({ kit: ['fonts/plain'] })
    const asked = (answer) => unpublished(groupsIn(root), 'https://npm.example', { fetchImpl: async (url) => answer(url) })
    await expect(asked((url) => (url.endsWith('.tgz') ? new Response('', { status: 404 }) : new Response(JSON.stringify({ version: '1.0.0' }))))).rejects.toThrow(/is being published, ask again/)
    await expect(asked(() => new Response('', { status: 503 }))).rejects.toThrow(/HTTP 503/)
  })
})

describe('the files of kit packages without their repositories', () => {
  it('come from the npm packages the locks name, once each, and only with the content they list', async () => {
    const { root, lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const tarballs = new Map(
      groupsIn(root).map((read) => {
        const { name: npm, folder } = writePackage(read, path.join(dir, 'packages'))
        const stage = path.join(dir, 'stage', path.basename(folder))
        fs.cpSync(folder, path.join(stage, 'package'), { recursive: true })
        execFileSync('tar', ['-czf', path.join(stage, 'p.tgz'), '-C', stage, 'package'])
        return [tarballPath(npm, '1.0.0'), fs.readFileSync(path.join(stage, 'p.tgz'))]
      }),
    )
    const asked = []
    const registry = (served) => async (url) => {
      asked.push(url)
      const bytes = served(new URL(url))
      return bytes ? new Response(bytes) : new Response('', { status: 404 })
    }
    const out = path.join(dir, 'kits', 'resources')
    const from = ['https://first.example/', 'https://second.example/']
    // The first registry has the other package under this one's name.
    const swapped = [...tarballs.values()].reverse()
    const served = registry(({ host, pathname }) => (host === 'first.example' ? swapped[[...tarballs.keys()].indexOf(pathname.slice(1))] : tarballs.get(pathname.slice(1))))
    expect(await fetchResources([lock, lock], out, { from, fetchImpl: served })).toBe(lock.files.length)
    expect(asked).toHaveLength(4)
    for (const file of lock.files) expect(sha256(fs.readFileSync(path.join(out, nameOf(file))))).toBe(file.sha256)
    asked.length = 0
    await fetchResources([lock], out, { from, fetchImpl: served })
    expect(asked).toEqual([])
    fs.rmSync(out, { recursive: true })
    await expect(fetchResources([lock], out, { from, fetchImpl: registry(() => null) })).rejects.toThrow(/@kition\/resource-fonts-plain@1\.0\.0 could not be had \(tried https:\/\/first\.example\/: HTTP 404; https:\/\/second/)
  })
})

describe('the kit’s packages', () => {
  const editor = (repo) => {
    const ui = path.join(dir, 'build', 'note-ui')
    write(path.join(ui, 'index.html'), '<!doctype html>')
    write(path.join(ui, 'kit.json'), fs.readFileSync(path.join(repo, 'kit.json')))
    writeFolder(repo, ui)
    return ui
  }

  it('have the lock, and leave out what comes from packages of its own', () => {
    const { repo, lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const ui = editor(repo)
    const packed = path.join(writeUi({ from: ui, out: path.join(dir, 'out') }), 'note-ui')
    expect(fs.readdirSync(packed).sort()).toEqual(['index.html', 'kit.json', 'resources.lock.json'])
    // One that only comes with the kit stays in it.
    const alone = lock.files.map((file, at) => (at === 0 ? { ...file, from: undefined } : file))
    write(path.join(ui, 'resources.lock.json'), textOf({ ...lock, files: alone }))
    expect(fs.readdirSync(path.join(writeUi({ from: ui, out: path.join(dir, 'out') }), 'note-ui', 'resources/fonts')).map((name) => `fonts/${name}`)).toEqual([nameOf(lock.files[0])])
    fs.rmSync(path.join(ui, 'resources', nameOf(lock.files[0])))
    expect(() => writeUi({ from: ui, out: path.join(dir, 'out') })).toThrow(/only comes with the kit/)
    write(path.join(ui, 'resources', 'fonts', 'Stray.ttf'), 'x')
    expect(() => writeUi({ from: ui, out: path.join(dir, 'out') })).toThrow(/Stray\.ttf is not listed/)
  })

  it('take the lock with the executable, and refuse a kit that names resources without one', () => {
    const { repo } = kit({ kit: ['fonts/plain'] })
    const build = path.join(dir, 'program')
    write(path.join(build, 'kit.json'), fs.readFileSync(path.join(repo, 'kit.json')))
    write(path.join(build, 'kition-note'), 'a program')
    const options = { dir: build, platform: 'linux-x64', out: path.join(dir, 'out'), agent: repo }
    const folder = writeHeadless(options)
    expect(fs.readFileSync(path.join(folder, 'resources.lock.json'), 'utf8')).toBe(fs.readFileSync(path.join(repo, 'resources.lock.json'), 'utf8'))
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).files).toContain('resources.lock.json')
    fs.rmSync(path.join(repo, 'resources.lock.json'))
    expect(() => writeHeadless(options)).toThrow(/has no resources\.lock\.json/)
  })
})
