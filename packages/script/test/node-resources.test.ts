// The fonts of a kit whose engine runs in Node (engine contract E9c): read by the package's lock from
// the folder beside it or the machine's, before a command measures text with them.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openKitPackage } from '../src/node'

/** An engine that draws "你" with `fonts/song/Song.ttf`, and "안" with `fonts/gothic/Gothic.ttf`. */
const ENGINE = `
const has = new Map()
const fonts = { '你': 'fonts/song/Song.ttf', '안': 'fonts/gothic/Gothic.ttf', '?': 'fonts/none/None.ttf' }
const needed = (text) => [...text].flatMap((c) => (fonts[c] && !has.has(fonts[c]) ? [fonts[c]] : []))
export const initSync = () => {}
export const taken = has
export class FakeDocument {
  constructor(text) { this.text = text; this.about = ''; this.came = 0 }
  static open(name, bytes) { return new FakeDocument(new TextDecoder().decode(bytes)) }
  static create() { return new FakeDocument('') }
  static packageResourcesToOpen(name, bytes) { return JSON.stringify(name.endsWith('.svg') ? needed(new TextDecoder().decode(bytes)) : []) }
  static addPackageResource(path, bytes) { has.set(path, bytes.length); return bytes.length > 0 }
  exportChanges() {}
  packageResources() { return JSON.stringify([...new Set(needed(this.text + this.about))]) }
  commandFonts(command, params) {
    const text = JSON.parse(params).text ?? ''
    this.about = needed(text).length ? text : ''
    return JSON.stringify(this.about ? [{ fontFamily: 'Song' }] : [])
  }
  resourcesCame() { this.came++ }
  execute(command, params) {
    this.about = ''
    if (command === 'text.set') this.text = JSON.parse(params).text
    return JSON.stringify({ text: this.text, fonts: [...has.keys()], came: this.came })
  }
  modelBatch(request) { return this.execute('text.set', request) }
  save() { return new TextEncoder().encode(this.text) }
  markSaved() {}
}
`

const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
const SONG = 'the font Song'
const GOTHIC = 'the font Gothic'

let root: string
let kit: string

const keep = (folder: string, bytes: string, content = bytes) => {
  mkdirSync(join(folder, 'fonts'), { recursive: true })
  writeFileSync(join(folder, 'fonts', `${sha256(bytes)}.ttf`), content)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kition-node-resources-'))
  kit = join(root, 'kits', 'fake-ui')
  mkdirSync(join(kit, 'engine'), { recursive: true })
  writeFileSync(join(kit, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.fake', version: '1.0.0' }))
  writeFileSync(join(kit, 'engine', 'fake.js'), ENGINE)
  writeFileSync(join(kit, 'engine', 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(kit, 'engine', 'fake_bg.wasm'), '')
  const file = (path: string, bytes: string) => ({ path, sha256: sha256(bytes), size: bytes.length, install: 'kit' })
  writeFileSync(join(kit, 'resources.lock.json'), JSON.stringify({ format: 1, files: [file('fonts/song/Song.ttf', SONG), file('fonts/gothic/Gothic.ttf', GOTHIC)] }))
  vi.stubEnv('KITION_HOME', join(root, 'home'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

const set = (text: string) => ['text.set', JSON.stringify({ text })] as const

describe('the fonts of a kit package opened in Node', () => {
  it('are read when a document needs one, from beside the package and from the machine', async () => {
    keep(join(root, 'kits', 'resources'), SONG)
    keep(join(root, 'home', 'resources'), GOTHIC)
    const file = (await openKitPackage(kit)).create('A.fake')
    expect(JSON.parse(file.engine.execute(...set('plain')))).toMatchObject({ fonts: [] })
    expect(JSON.parse(file.engine.execute(...set('你'))), 'before the command ran').toMatchObject({ fonts: ['fonts/song/Song.ttf'], came: 1 })
    expect(JSON.parse(file.engine.modelBatch(JSON.stringify({ text: '안' })))).toMatchObject({ fonts: ['fonts/song/Song.ttf', 'fonts/gothic/Gothic.ttf'], came: 2 })
  })

  it('are read before a file that is measured while it is opened, and after another', async () => {
    keep(join(root, 'elsewhere'), SONG)
    const kitPackage = await openKitPackage(kit, { resources: join(root, 'elsewhere') })
    const words = new TextEncoder().encode('你')
    expect(JSON.parse(kitPackage.open('A.svg', words).engine.execute('text.read', '{}'))).toMatchObject({ fonts: ['fonts/song/Song.ttf'], came: 0 })
  })

  it('that are not here refuse what measures with them and nothing else', async () => {
    keep(join(root, 'kits', 'resources'), SONG, 'another font')
    const kitPackage = await openKitPackage(kit)
    expect(() => kitPackage.open('A.svg', new TextEncoder().encode('你'))).toThrow(/A\.svg was not opened: .*kition resources fetch fake\. Missing: fonts\/song\/Song\.ttf/)
    const file = kitPackage.create('A.fake')
    expect(() => file.engine.execute(...set('你'))).toThrow(/the document was not changed/)
    expect(JSON.parse(file.engine.execute('text.read', '{}'))).toMatchObject({ text: '' })
    const open = kitPackage.open('A.fake', new TextEncoder().encode('你'))
    expect(JSON.parse(open.engine.execute('text.read', '{}')), 'a read of a document drawn with another font').toMatchObject({ text: '你' })
    expect(() => open.engine.execute('file.export', '{}')).toThrow(/Missing/)
    keep(join(root, 'home', 'resources'), SONG)
    expect(JSON.parse(open.engine.execute('file.export', '{}')), 'got meanwhile').toMatchObject({ fonts: ['fonts/song/Song.ttf'] })
  })

  it('the kit does not list are said to be none', async () => {
    const file = (await openKitPackage(kit)).create('A.fake')
    expect(JSON.parse(file.engine.execute(...set('?')))).toMatchObject({ text: '?', fonts: ['fonts/none/None.ttf'] })
  })
})
