import { KitEngine } from './kitEngine'
import type { KitHost } from './kitHost'
import type { KitModuleCreation, KitModuleManifest } from './kitModule'

/**
 * Makes a new file with a kit's SDK: an empty document of the given size,
 * optionally prepared with commands (import a clip, build a sequence from it),
 * then saved and written to `path` through the host. No kit process is involved. `creation`
 * `blank` is for a person's New only (the create menu): the kit's `createBlankDocument` when its
 * module has one.
 */
export async function createKitFile(
  host: KitHost,
  manifest: KitModuleManifest,
  path: string,
  size: { width: number; height: number },
  prepare?: (engine: KitEngine) => Promise<void>,
  creation: KitModuleCreation = 'plain',
) {
  const name = path.split('/').filter(Boolean).pop() || path
  const engine = await KitEngine.create(manifest, name, size.width, size.height, host.lend?.(path) ?? null, false, host.fonts ?? null, creation)
  try {
    if (prepare) await prepare(engine)
    const { bytes, revision } = await engine.serialize()
    try {
      await host.write(path, bytes)
    } catch (error) {
      await engine.saveDropped().catch(() => undefined)
      throw error
    }
    // The file is there, whatever the engine makes of it.
    await engine.markSaved(revision).catch(() => undefined)
  } finally {
    engine.dispose()
  }
}
