// @vitest-environment jsdom
/** The command list comes with the opened document: menus, shortcuts and the command bar are never without it. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useKitEditorState, type KitEditor, type KitSession } from '../editor'
import type { HostConnection } from '../host'
import { EMPTY_UI_CONFIG } from '../uiConfig'
import { createUiStore } from '../uiStore'
import { KitEngine, type KitEngineRequest } from './kitEngine'
import type { KitModuleManifest } from './kitModule'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const module = vi.hoisted(() => ({ doc: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => module.doc,
  createKitModuleDocument: () => module.doc,
  kitModuleResources: async () => null,
  kitModuleResourcesToOpen: async () => [],
}))
const { handle } = await import('./kitEngine.worker')

const manifest: KitModuleManifest = { kitId: 'kit.test', dir: 'test-kit', module: 'kition_test_kit', documentClass: 'TestDocument' }

/** A page's worker that is the worker's own code, and what the page asked it. */
class LocalWorker {
  static asked: string[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  postMessage({ id, request }: { id: number; request: KitEngineRequest }) {
    LocalWorker.asked.push(request.method)
    void handle(request).then(({ value }) => this.onmessage?.({ data: { id, ok: true, value } } as MessageEvent))
  }
  terminate() {}
}

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.unstubAllGlobals()
  LocalWorker.asked = []
})

describe('the command list of a document', () => {
  it.each(['open', 'create'] as const)('comes with the answer to %s, and is there in the first picture', async (method) => {
    vi.stubGlobal('Worker', LocalWorker)
    module.doc = {
      width: 1, height: 1, revision: 0n, dirty: false,
      execute: () => '{}', inspect: () => '{}', render: () => new Uint8Array(), renderArea: () => new Uint8Array(),
      commands: () => JSON.stringify([{ id: 'edit.fill', title: 'Fill', menu: ['Edit'], shortcut: 'Mod+K', enabled: true, mutates: true }]),
      save: () => new Uint8Array(), markSaved: () => undefined, free: () => undefined,
    }
    const doc = method === 'open' ? await KitEngine.open(manifest, 'a.test', new ArrayBuffer(1)) : await KitEngine.create(manifest, 'a.test', 1, 1)
    expect(LocalWorker.asked).toEqual([method])
    expect(doc.info).not.toHaveProperty('commandList')

    const host = { ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined) } as unknown as HostConnection
    const drawn: string[][] = []
    let shown: KitEngine | null = null
    function Probe() {
      const editor: KitEditor = useKitEditorState({ doc: shown, change: { revision: 0, damage: null } } as unknown as KitSession<unknown>, host, (key) => key, 'k')
      drawn.push(editor.commands.map((command) => command.id))
      return null
    }
    const root = createRoot(document.createElement('div'))
    cleanups.push(() => act(() => root.unmount()))
    await act(async () => root.render(<Probe />))
    expect(drawn.splice(0).every((ids) => ids.length === 0)).toBe(true)
    shown = doc
    await act(async () => root.render(<Probe />))
    expect(drawn[0]).toEqual(['edit.fill'])
    // Opened again: the menus keep the list they had until the new document is there.
    shown = null
    await act(async () => root.render(<Probe />))
    expect(drawn.at(-1)).toEqual(['edit.fill'])
  })
})
