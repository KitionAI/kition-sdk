/// <reference types="node" />
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { KITS } from '../kits/index'
import publishedKits from '../../../base/published-kits.json'
import { kitDescriptor } from '../src/index'
import { openKitPackage } from '../src/node'

const kition = resolve(process.env.KITION_DIR ?? fileURLToPath(new URL('../../../../kition', import.meta.url)))
const kitsDir = resolve(process.env.KITION_KITS_DIR ?? join(kition, 'public/kits'))
const kitPackage = (kit: string) => join(kitsDir, `${kit}-ui`)
const lockFile = join(kition, 'kits/kits.lock.json')

/**
 * The package of `kit` the bundled module was generated from: the one in `kitsDir` when its
 * kit-ui.json names the version and commit kits.lock.json pins (as sync-kits.mjs requires), else
 * null (no checkout, or a local build of another commit, which the bundle never came from).
 */
function pinnedPackage(kit: string): string | null {
  if (!existsSync(lockFile)) return null
  const pinned = (JSON.parse(readFileSync(lockFile, 'utf8')) as Record<string, { version: string; commit: string }>)[kit]
  const manifest = join(kitPackage(kit), 'kit-ui.json')
  if (!pinned || !existsSync(manifest)) return null
  const shipped = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string; commit?: string }
  return shipped.version === pinned.version && shipped.commit === pinned.commit ? kitPackage(kit) : null
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('the generated kits', () => {
  it('register every kit Kition ships with an object model', () => {
    expect(Object.keys(KITS).sort()).toEqual(publishedKits.map((kit) => `kit.${kit}`).sort())
    for (const [id, kit] of Object.entries(KITS)) {
      expect(kitDescriptor(id)).toBe(kit)
      expect((kit.schema as { kit: string }).kit).toBe(id)
    }
  })

  it('match the schema each pinned kit package ships (model/schema.json), where the package ships one', () => {
    // packages/script/scripts/sync-kits.mjs regenerates them from the packages kits.lock.json pins;
    // a package checked out at another commit is not the one they were generated from.
    for (const [id, kit] of Object.entries(KITS)) {
      const packageDir = pinnedPackage(id.slice('kit.'.length))
      if (packageDir === null) continue
      const shipped = join(packageDir, 'model', 'schema.json')
      if (!existsSync(shipped)) continue
      expect(kit.schema, `${id}: regenerate it with packages/script/scripts/sync-kits.mjs`).toEqual(JSON.parse(readFileSync(shipped, 'utf8')))
    }
  })

  it('refuse a kit package whose model/schema.json is another kit’s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kition-sdk-package-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'model'))
    writeFileSync(join(dir, 'kit-ui.json'), JSON.stringify({ kitId: 'kit.doc', version: '1.0.0' }))
    writeFileSync(join(dir, 'model', 'schema.json'), JSON.stringify({ kdm: 1, kit: 'kit.sheet', schemaVersion: 1, root: 'Workbook', types: {} }))
    await expect(openKitPackage(dir)).rejects.toThrow(/schema of kit.sheet, not of kit.doc/)
  })

})
