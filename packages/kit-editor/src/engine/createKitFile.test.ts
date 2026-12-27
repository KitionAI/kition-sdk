import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createKitFile } from './createKitFile'
import { KitEngine } from './kitEngine'
import type { KitHost } from './kitHost'
import type { KitModuleManifest } from './kitModule'

const told: string[] = []
const engine = {
  serialize: async () => ({ bytes: new ArrayBuffer(3), revision: 7 }),
  markSaved: async (revision: number) => void told.push(`saved ${revision}`),
  saveDropped: async () => void told.push('dropped'),
  dispose: () => void told.push('closed'),
}

/** regressions/issue-save-dropped: the kit that makes a new file hears what became of its bytes, as of any other save. */
describe('a new file made by a kit', () => {
  beforeEach(() => {
    told.length = 0
    vi.spyOn(KitEngine, 'create').mockResolvedValue(engine as unknown as KitEngine)
  })

  const make = (write: () => Promise<unknown>) => createKitFile({ write } as unknown as KitHost, {} as KitModuleManifest, 'notes/new.kgrid', { width: 1, height: 1 })

  it('tells the document that it was saved once the file is there', async () => {
    await make(async () => void told.push('written'))
    expect(told).toEqual(['written', 'saved 7', 'closed'])
  })

  it('tells the document that the save did not reach the file, and fails as the write did', async () => {
    await expect(make(async () => Promise.reject(new Error('the disk is full')))).rejects.toThrow('the disk is full')
    expect(told).toEqual(['dropped', 'closed'])
  })
})
