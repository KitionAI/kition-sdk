// The files a kit brings that are not in its engine (tools/resources.mjs): the kit's lock, the
// folder that holds them by their content, their npm packages, and the kit's packages without them.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tarballPath } from './kit-npm.mjs'
import { writeHeadless, writeUi } from './kit-npm-package.mjs'
import { fetchResources, groupsOfKits, lockOf, nameOf, packageOf, readGroup, textOf, writeFolder, writePackage } from './resources.mjs'

let dir
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'resources-')))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

/** A folder of a group: its files, its licence's text and what its resource.json says. */
function group(root, name, files, { version = '1.0.0', id = 'OFL-1.1', text = 'OFL.txt' } = {}) {
  for (const [file, bytes] of Object.entries(files)) write(path.join(root, name, file), bytes)
  write(path.join(root, name, 'resource.json'), JSON.stringify({ version, license: { id, text } }))
}

/** A kit's repository beside a kition-fonts, its lock written. */
function kit(resources) {
  const repo = path.join(dir, 'kition-note')
  const fonts = path.join(dir, 'kition-fonts')
  group(fonts, 'fonts/plain', { 'Plain.ttf': 'a sans face', 'Plain-Bold.ttf': 'its bold', 'OFL.txt': 'terms', 'METADATA.pb': 'none of it' })
  group(fonts, 'fonts/book', { 'Book.otf': 'a serif face', LICENSE: 'apache' }, { id: 'Apache-2.0', text: 'LICENSE.txt' })
  write(path.join(repo, 'kit.json'), JSON.stringify({ id: 'kit.note', name: 'Note', version: '0.1.0', license: 'Apache-2.0', formats: [{ id: 'md', extensions: ['md'], role: 'edit' }], headless: { executable: 'kition-note', protocol: 'kition-kit/1' }, resources }))
  const lock = lockOf(repo)
  write(path.join(repo, 'resources.lock.json'), textOf(lock))
  return { repo, fonts, lock }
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

  it('takes a group of the kit’s own before one of kition-fonts', () => {
    const { repo } = kit({ kit: ['fonts/plain'] })
    group(path.join(repo, 'assets'), 'fonts/plain', { 'Mine.ttf': 'the kit’s own', 'OFL.txt': 'terms' })
    expect(lockOf(repo).files.map((file) => file.path)).toEqual(['fonts/plain/Mine.ttf', 'fonts/plain/OFL.txt'])
  })

  it('takes one from a catalogue of kition-fonts that only some kits may use', () => {
    const { repo, fonts } = kit({ kit: ['fonts/plain'] })
    group(fonts, 'photo/fonts/regional', { 'Regional.otf': 'for one kit', 'OFL.txt': 'terms' })
    expect(readGroup('fonts/regional', { repo }).files.map((file) => file.path)).toEqual(['fonts/regional/Regional.otf', 'fonts/regional/OFL.txt'])
  })

  it('refuses a group that is not whole: no kind, no licence, no text, no file, named twice', () => {
    const { repo, fonts } = kit({})
    const read = (name) => () => readGroup(name, { repo })
    expect(read('models/plain')).toThrow(/no kind of files models/)
    expect(read('fonts/../plain')).toThrow(/is no group/)
    expect(read('fonts/none')).toThrow(/no folder with a resource\.json/)
    group(fonts, 'fonts/free', { 'Free.ttf': 'x', 'OFL.txt': 'terms' }, { id: 'Proprietary' })
    expect(read('fonts/free')).toThrow(/its licence is "Proprietary"/)
    group(fonts, 'fonts/bare', { 'Bare.ttf': 'x' })
    expect(read('fonts/bare')).toThrow(/its licence's text "OFL\.txt" is not among/)
    group(fonts, 'fonts/empty', { 'OFL.txt': 'terms' })
    expect(read('fonts/empty')).toThrow(/no ttf, .* file/)
    group(fonts, 'fonts/loose', { 'Loose.ttf': 'x', 'OFL.txt': 'terms' }, { version: 'latest' })
    expect(read('fonts/loose')).toThrow(/is not <major>\.<minor>\.<patch>/)
    write(path.join(repo, 'kit.json'), JSON.stringify({ resources: { kit: ['fonts/plain'], use: ['fonts/plain'] } }))
    expect(() => lockOf(repo)).toThrow(/names fonts\/plain twice/)
  })
})

describe('the files themselves', () => {
  it('are written once each by their content, and refused when they are not the lock’s', () => {
    const { repo, fonts, lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const out = path.join(dir, 'public')
    expect(writeFolder(repo, out)).toBe(5)
    expect(fs.readFileSync(path.join(out, 'resources/fonts', `${sha256('a serif face')}.otf`), 'utf8')).toBe('a serif face')
    expect(fs.readdirSync(path.join(out, 'resources'))).toEqual(['fonts'])
    expect(fs.readdirSync(path.join(out, 'resources/fonts')).map((name) => `fonts/${name}`).sort()).toEqual(lock.files.map(nameOf).sort())
    expect(JSON.parse(fs.readFileSync(path.join(out, 'resources.lock.json'), 'utf8'))).toEqual(lock)
    write(path.join(fonts, 'fonts/book/Book.otf'), 'changed since')
    expect(() => writeFolder(repo, out)).toThrow(/fonts\/book\/Book\.otf is not the file/)
  })

  it('are packed for npm at the paths the lock gives them', () => {
    const { repo } = kit({ kit: ['fonts/book'] })
    const { name, version, folder } = writePackage(readGroup('fonts/book', { repo }), path.join(dir, 'packages'))
    expect([name, version, path.basename(folder)]).toEqual(['@kition/resource-fonts-book', '1.0.0', 'resource-fonts-book'])
    expect(fs.readFileSync(path.join(folder, 'fonts/book/Book.otf'), 'utf8')).toBe('a serif face')
    expect(fs.readFileSync(path.join(folder, 'fonts/book/LICENSE.txt'), 'utf8')).toBe('apache')
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'))).toMatchObject({ license: 'Apache-2.0', files: ['fonts'] })
  })
})

describe('the files of kit packages without their repositories', () => {
  it('come from the npm packages the locks name, once each, and only with the content they list', async () => {
    const { repo, lock } = kit({ kit: ['fonts/plain'], use: ['fonts/book'] })
    const tarballs = new Map(
      ['fonts/plain', 'fonts/book'].map((name) => {
        const { name: npm, folder } = writePackage(readGroup(name, { repo }), path.join(dir, 'packages'))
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

describe('a group several kits have in their own repositories', () => {
  it('is one package, and refused when its files are not the same', () => {
    const repos = ['kition-doc', 'kition-layout'].map((name) => {
      const repo = path.join(dir, name)
      group(path.join(repo, 'assets'), 'fonts/serif', { 'Serif.ttf': 'a serif face', 'OFL.txt': 'terms' })
      write(path.join(repo, 'kit.json'), JSON.stringify({ resources: { kit: ['fonts/serif'] } }))
      return repo
    })
    expect(groupsOfKits(repos).map((read) => read.group)).toEqual(['fonts/serif'])
    write(path.join(repos[1], 'assets/fonts/serif/Serif-Bold.ttf'), 'one more')
    expect(() => groupsOfKits(repos)).toThrow(/fonts\/serif is not the same in .*kition-doc.* and .*kition-layout/)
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
