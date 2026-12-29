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
})
