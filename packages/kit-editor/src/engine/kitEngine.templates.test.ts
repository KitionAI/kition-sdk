// @vitest-environment jsdom
/**
 * The engine worker says in its info whether the kit's engine module has both static members a
 * template needs in the page, `forkFile` and `instantiateFormat` (KitTemplates 1.0 TI1, E23), read
 * from the module it loaded for the document, so the editor offers the shared gallery only then
 * without loading the module again.
 */
import { describe, expect, it, vi } from 'vitest'
import type { KitModuleManifest } from './kitModule'

const fake = vi.hoisted(() => ({ statics: {} as Record<string, unknown> }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({ TestDocument: fake.statics }),
  openKitModuleDocument: () => doc(),
  createKitModuleDocument: () => doc(),
}))

const { handle } = await import('./kitEngine.worker')

const manifest = { kitId: 'kit.test', module: 'test', documentClass: 'TestDocument' } as KitModuleManifest

function doc() {
  return {
    width: 10,
    height: 10,
    revision: 0n,
    dirty: false,
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: () => '{}',
    inspect: () => '{}',
    commands: () => '[]',
    save: () => new Uint8Array([1]),
    markSaved: () => undefined,
    free: () => undefined,
  }
}

const opened = async () => ((await handle({ method: 'open', manifest, name: 'a.kdoc', bytes: new ArrayBuffer(1), lent: null, kdmState: null })).value as { templates?: boolean })

describe('info.templates', () => {
  it('is true only when the module has both forkFile and instantiateFormat', async () => {
    const member = () => new Uint8Array()
    fake.statics = { forkFile: member, instantiateFormat: member }
    expect((await opened()).templates).toBe(true)
    fake.statics = { instantiateFormat: member }
    expect((await opened()).templates).toBeUndefined()
    fake.statics = { forkFile: member }
    expect((await opened()).templates).toBeUndefined()
    fake.statics = {}
    expect((await opened()).templates).toBeUndefined()
  })
})
