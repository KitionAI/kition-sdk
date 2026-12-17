/**
 * Lent fonts, the worker side (engine contract E9b; Kit UI protocol section 7o): the fonts
 * installed where the host runs, which the engine never looks for itself. Once a document opened
 * and after each request that may change what it uses, the worker asks the engine which families
 * the document uses (`fontFamilies()`), asks the page for those it has not asked for (the page
 * asks the host, `host/matchFonts`), and gives the engine every file the host lent in one call
 * (`addFonts`), before it answers the next request. The first time it also tells the engine which
 * families the host can lend (`setFontFamilies`), what its font pickers offer. kition-headless does
 * the same with the Kit Process Protocol's `fonts.*`, so the page and an agent's headless kit lay
 * the document out with the same faces (KHP A26).
 */

import type { KitFontFamilyEntry, KitFontUse, KitLentFace } from '@kition/kit-ui-protocol'

/** The engine's font hooks (`kition_kit::export_kit_document!`): static on the document class. */
export type KitFontHooks = {
  addFonts: (bytes: Uint8Array, lengths: Uint32Array, indices: Int32Array) => number
  setFontFamilies: ((families: string) => void) | null
}

/** One round trip to the page: the families the host can lend when `list`, and the faces it lends for `fontFamilies`. */
export type KitFontAsk = (request: { list: boolean; fontFamilies: KitFontUse[] }) => Promise<{ fontFamilies?: KitFontFamilyEntry[]; faces: KitLentFace[] }>

/** A family's key: what makes two uses the same ask. */
function key(font: KitFontUse) {
  return JSON.stringify([font.fontFamily, font.weight ?? null, font.italic ?? null])
}

/** The families a document says it uses (`fontFamilies()` as JSON), checked; none when it says nothing it can be asked for. */
export function parseFontUses(json: unknown): KitFontUse[] {
  let list: unknown
  try {
    list = typeof json === 'string' ? JSON.parse(json) : null
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list.flatMap((item) => {
    const font = item as KitFontUse | null
    if (typeof font?.fontFamily !== 'string' || !font.fontFamily) return []
    return [{ fontFamily: font.fontFamily, ...(Number.isInteger(font.weight) ? { weight: font.weight } : {}), ...(typeof font.italic === 'boolean' ? { italic: font.italic } : {}) }]
  })
}

/** The files of one `addFonts` call, one after another, with each file's length and face index. */
export function packFaces(faces: readonly KitLentFace[]) {
  const total = faces.reduce((sum, face) => sum + face.bytes.byteLength, 0)
  const bytes = new Uint8Array(total)
  const lengths = new Uint32Array(faces.length)
  const indices = new Int32Array(faces.length)
  let at = 0
  faces.forEach((face, i) => {
    bytes.set(new Uint8Array(face.bytes), at)
    at += face.bytes.byteLength
    lengths[i] = face.bytes.byteLength
    indices[i] = face.index
  })
  return { bytes, lengths, indices }
}

/** What one worker asked its page for: the families it can lend once, then each family once. */
export class LentFonts {
  private listed = false
  private readonly asked = new Set<string>()

  constructor(private readonly ask: KitFontAsk) {}

  /**
   * Lends the engine what `uses` has that was not asked for yet; resolves once the engine has it
   * (or the page lent nothing). A page or host that fails lends nothing: the document keeps the
   * kit's own fonts. Answers how many faces the engine added.
   */
  async lend(uses: readonly KitFontUse[], hooks: KitFontHooks): Promise<number> {
    const wanted: KitFontUse[] = []
    for (const font of uses) {
      const id = key(font)
      if (this.asked.has(id)) continue
      this.asked.add(id)
      wanted.push(font)
    }
    const list = !this.listed && hooks.setFontFamilies !== null
    if (!wanted.length && !list) return 0
    this.listed = true
    let answer: Awaited<ReturnType<KitFontAsk>>
    try {
      answer = await this.ask({ list, fontFamilies: wanted })
    } catch {
      return 0
    }
    if (list && answer.fontFamilies) {
      try {
        hooks.setFontFamilies?.(JSON.stringify(answer.fontFamilies))
      } catch {
        // An engine that cannot take the list offers its own fonts only.
      }
    }
    if (!answer.faces.length) return 0
    const { bytes, lengths, indices } = packFaces(answer.faces)
    try {
      return hooks.addFonts(bytes, lengths, indices)
    } catch {
      return 0
    }
  }
}
