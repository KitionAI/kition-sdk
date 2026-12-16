import { expect, it } from 'vitest'
import { openKitModuleDocument, type KitModuleManifest } from './kitModule'

/**
 * `openWithReplica` gets whether the file is unchanged since its replica was stored as its fifth
 * argument (regressions/issue-commenter-comments-reopened): the engine then keeps the replica's
 * comment threads, a commenter's among them.
 */
it('passes fileUnchanged to openWithReplica', () => {
  const seen: unknown[] = []
  const Doc = {
    open: () => ({ opened: 'file' }),
    openWithReplica: (...args: unknown[]) => {
      seen.push(args[4])
      return { opened: 'replica' }
    },
  }
  const module = { default: async () => undefined, Doc } as unknown as Parameters<typeof openKitModuleDocument>[0]
  const manifest = { kitId: 'kit.test', documentClass: 'Doc', module: 'kit_test.js' } as KitModuleManifest
  const replica = { snapshot: new ArrayBuffer(1), blobs: new ArrayBuffer(0) }
  openKitModuleDocument(module, manifest, 'a.md', new Uint8Array([1]), { ...replica, fileUnchanged: true })
  openKitModuleDocument(module, manifest, 'a.md', new Uint8Array([1]), { ...replica, fileUnchanged: false })
  openKitModuleDocument(module, manifest, 'a.md', new Uint8Array([1]), replica)
  expect(seen).toEqual([true, false, false])
})
