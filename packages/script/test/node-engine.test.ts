// Which file of a kit package's `engine/` a script in Node loads.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openKitPackage } from '../src/node'

/** An engine whose document is a text, and which starts with the WebAssembly it is given. */
const ENGINE = `
let started = ''
export const initSync = ({ module }) => { started = new TextDecoder().decode(module) }
export class FakeDocument {
  constructor(text) { this.text = started + text; this.revision = 0 }
  static open(name, bytes) { return new FakeDocument(new TextDecoder().decode(bytes)) }
  static create() { return new FakeDocument('') }
  exportChanges() {}
  save() { return new TextEncoder().encode(this.text) }
}
`
/** What a page runs before the engine: no engine, and nothing a script in Node can use. */
const EARLY = `throw new Error('early.js was loaded in Node')`

let root: string
const put = (name: string, text: string) => writeFileSync(join(root, 'engine', name), text)
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kition-node-engine-'))
  mkdirSync(join(root, 'engine'))
  writeFileSync(join(root, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.note', version: '1.0.0' }))
  put('package.json', JSON.stringify({ type: 'module' }))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the engine of a kit package in Node', () => {
  it('is the module named as its WebAssembly, whatever else is in the folder', async () => {
    put('early.js', EARLY)
    put('edit-968cafd079bf72c0.wasm', 'edit ')
    put('fake_kit.js', ENGINE)
    put('fake_kit_bg.wasm', 'core ')
    put('rare-a4c9bb6d50e0146c.wasm', 'rare ')
    const file = (await openKitPackage(root)).open('A.fake', new TextEncoder().encode('one'))
    expect(new TextDecoder().decode(file.save())).toBe('core one')
  })

  it('is refused when no module has that name', async () => {
    put('early.js', EARLY)
    put('fake_kit_bg.wasm', 'core ')
    await expect(openKitPackage(root)).rejects.toThrow('holds no engine')
  })
})
