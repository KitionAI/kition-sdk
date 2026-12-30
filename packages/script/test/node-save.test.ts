// What a script says of the bytes of a document it opened in Node (engine contract E4): the document is
// saved once they are written, and not before.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openKitPackage, type NodeKitDocument } from '../src/node'

/** An engine whose document is a text, and which notes what it is told of its saves. */
const ENGINE = `
export const initSync = () => {}
export class FakeDocument {
  constructor(text) { this.text = text; this.kept = text; this.revision = 0; this.told = [] }
  static open(name, bytes) { return new FakeDocument(new TextDecoder().decode(bytes)) }
  static create() { return new FakeDocument('') }
  exportChanges() {}
  get dirty() { return this.text !== this.kept }
  commands() { return '[]' }
  modelDescribe() { return '{}' }
  modelBatch() { return '{}' }
  execute(command, params) { this.text = JSON.parse(params).text; this.revision++; return '{}' }
  save(name) { this.out = this.text; return new TextEncoder().encode(name ? name + ':' + this.text : this.text) }
  markSaved() { this.kept = this.out; this.told.push('saved') }
  saveDropped() { this.told.push('dropped') }
}
`

/** One that keeps what each `save` gave until it hears of it, as the kits' engines do (`kition_kit::session::SavedState`). */
const KEEPING_ENGINE = `${ENGINE.replace('export class', 'class')}
export class KeepingDocument extends FakeDocument {
  static open(name, bytes) { return new KeepingDocument(new TextDecoder().decode(bytes)) }
  get dirty() { return this.unknown || super.dirty }
  save(name) {
    if (this.given !== undefined && this.given !== this.kept) this.unknown = true
    this.given = this.text
    return super.save(name)
  }
  markSaved() { this.unknown = false; this.given = undefined; super.markSaved() }
  saveDropped() { this.given = undefined; super.saveDropped() }
}
`

let root: string
let file: NodeKitDocument
const told = () => (file.engine as unknown as { told: string[] }).told
const write = (text: string) => file.engine.execute('text.set', JSON.stringify({ text }))
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'kition-node-save-'))
  mkdirSync(join(root, 'engine'))
  writeFileSync(join(root, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.note', version: '1.0.0' }))
  writeFileSync(join(root, 'engine', 'fake.js'), ENGINE)
  writeFileSync(join(root, 'engine', 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(root, 'engine', 'fake_bg.wasm'), '')
  file = (await openKitPackage(root)).open('A.fake', new TextEncoder().encode('one'))
  write('two')
})
/** The same document in an engine that keeps what each `save` gave. */
async function inKeepingEngine() {
  const dir = join(root, 'keeping')
  mkdirSync(join(dir, 'engine'), { recursive: true })
  writeFileSync(join(dir, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.note', version: '1.0.0' }))
  writeFileSync(join(dir, 'engine', 'keeping.js'), KEEPING_ENGINE)
  writeFileSync(join(dir, 'engine', 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(dir, 'engine', 'keeping_bg.wasm'), '')
  file = (await openKitPackage(dir)).open('A.fake', new TextEncoder().encode('one'))
  write('two')
}
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** The `saved` events the object model hears from now on. */
async function heard() {
  const events: unknown[] = []
  const document = await file.model()
  document.on('saved', (event) => events.push(event))
  return events
}

describe('saving a document opened in Node', () => {
  it('gives a copy, which leaves the document unsaved', async () => {
    const events = await heard()
    expect(text(file.save())).toBe('two')
    expect(text(file.save('B.txt'))).toBe('B.txt:two')
    expect([file.engine.dirty, told(), events]).toEqual([true, ['dropped', 'dropped'], []])
  })

  it('is saved once its bytes are written', async () => {
    const events = await heard()
    let kept = ''
    await file.saveTo(async (bytes) => {
      await new Promise((done) => setTimeout(done, 5))
      expect([file.engine.dirty, events]).toEqual([true, []])
      kept = text(bytes)
    })
    expect([kept, file.engine.dirty, told(), events]).toEqual(['two', false, ['saved'], [{ version: null }]])
  })

  it('stays unsaved when they are not, and the next save writes it', async () => {
    const events = await heard()
    await expect(file.saveTo(() => { throw new Error('the disk is full') })).rejects.toThrow('the disk is full')
    await expect(file.saveTo(() => Promise.reject(new Error('no such folder')))).rejects.toThrow('no such folder')
    expect([file.engine.dirty, told(), events]).toEqual([true, ['dropped', 'dropped'], []])
    await file.saveTo(() => undefined)
    expect([file.engine.dirty, events.length]).toEqual([false, 1])
  })

  it('keeps what changed while they were written unsaved, tells the engine nothing of a copy then, and saves in order', async () => {
    const written: string[] = []
    const slow = file.saveTo(async (bytes) => {
      await new Promise((done) => setTimeout(done, 5))
      written.push(text(bytes))
    })
    const next = file.saveTo((bytes) => written.push(text(bytes)))
    await new Promise((done) => setTimeout(done, 0))
    write('three')
    expect(text(file.save())).toBe('three')
    expect(told()).toEqual([])
    await slow
    expect([file.engine.dirty, told()]).toEqual([true, []])
    await next
    expect([written, file.engine.dirty, told()]).toEqual([['two', 'three'], false, ['saved']])
  })

  it('has something to save when it is changed back while another state of it was written', async () => {
    const events = await heard()
    await file.saveTo(() => {
      expect(file.dirty).toBe(true)
      write('one')
      // The engine is back at what it calls saved, and the file is about to hold something else.
      expect([file.engine.dirty, file.dirty]).toEqual([false, true])
    })
    // The file was written, and does not hold the document.
    expect([file.engine.dirty, file.dirty, told(), events.length]).toEqual([false, true, [], 1])
    await expect(file.saveTo(() => { throw new Error('the disk is full') })).rejects.toThrow('the disk is full')
    expect(file.dirty).toBe(true)
    file.save()
    expect(file.dirty).toBe(true)
    await file.saveTo((bytes) => expect(text(bytes)).toBe('one'))
    expect(file.dirty).toBe(false)
  })

  it('is as it was after a write that failed, changed back meanwhile or not', async () => {
    await expect(file.saveTo(() => {
      write('one')
      throw new Error('the disk is full')
    })).rejects.toThrow('the disk is full')
    // Nothing was written: the file holds the document.
    expect(file.dirty).toBe(false)
  })

  it('counts nothing as saved that an engine without a revision cannot tell unchanged', async () => {
    Object.defineProperty(file.engine, 'revision', { get: () => undefined, set: () => undefined })
    let kept = ''
    await file.saveTo((bytes) => {
      kept = text(bytes)
      write('three')
    })
    expect([kept, file.dirty, told()]).toEqual(['two', true, []])
  })

  it('gives a copy of the bytes that are being written, which the engine does not make again', async () => {
    await inKeepingEngine()
    const copies: string[] = []
    await expect(file.saveTo((bytes) => {
      const copy = file.save()
      copies.push(text(copy))
      copy.fill(0)
      bytes.fill(0)
      copies.push(text(file.save()))
      throw new Error('the disk is full')
    })).rejects.toThrow('the disk is full')
    expect([copies, file.dirty]).toEqual([['two', 'two'], true])
    // The file still holds what it held, and the engine knows it.
    write('one')
    expect([file.engine.dirty, file.dirty]).toEqual([false, false])
  })

  it('gives a copy that shares nothing with the bytes that are being written, of whatever kind they are', async () => {
    const made = file.engine.save.bind(file.engine)
    file.engine.save = (name) => Buffer.from(made(name))
    let kept = ''
    await file.saveTo(async (bytes) => {
      expect(Buffer.isBuffer(bytes)).toBe(true)
      file.save().fill(0)
      await new Promise((done) => setTimeout(done, 0))
      expect(text(file.save())).toBe('two')
      kept = text(bytes)
    })
    expect([kept, file.dirty]).toEqual(['two', false])
  })

  it('says of an engine without a revision that it cannot save, and writes nothing', async () => {
    const dir = join(root, 'untold')
    mkdirSync(join(dir, 'engine'), { recursive: true })
    writeFileSync(join(dir, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.note', version: '1.0.0' }))
    writeFileSync(join(dir, 'engine', 'untold.js'), ENGINE.replace(' this.revision = 0;', '').replace(' this.revision++;', ''))
    writeFileSync(join(dir, 'engine', 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(dir, 'engine', 'untold_bg.wasm'), '')
    file = (await openKitPackage(dir)).open('A.fake', new TextEncoder().encode('one'))
    expect([file.engine.revision, file.dirty]).toEqual([undefined, false])
    write('two')
    const events = await heard()
    let writes = 0
    await expect(file.saveTo(() => writes++)).rejects.toThrow('the engine of kit.note tells no revision, so nothing was written')
    expect([writes, file.dirty, told(), events]).toEqual([0, true, [], []])
    // The script that writes them by itself says so to the engine.
    expect(text(file.engine.save())).toBe('two')
    file.engine.markSaved()
    expect(file.dirty).toBe(false)
  })

  it('makes a copy of what changed since, or in another format, while the bytes are written', async () => {
    await file.saveTo(() => {
      expect(text(file.save('B.txt'))).toBe('B.txt:two')
      write('three')
      expect(text(file.save())).toBe('three')
    })
    expect([file.dirty, told()]).toEqual([true, []])
  })
})
