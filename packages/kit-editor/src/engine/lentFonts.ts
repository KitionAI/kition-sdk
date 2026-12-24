/**
 * Lent fonts, the worker side (engine contract E9b; Kit UI protocol section 7o): the fonts
 * installed where the host runs, which the engine never looks for itself. Once a document opened
 * and after each request that may change what it uses, the worker asks the engine which families
 * the document uses (`fontFamilies()`), asks the page for those it has not asked for (the page
 * asks the host, `host/matchFonts`), and gives the engine every file the host lent in one call
 * (`addFonts`), before it answers the next request. A command that needs a font while it runs says
 * so before it does (`commandFonts()`). The first time it also tells the engine which families the
 * host can lend (`setFontFamilies`), what its font pickers offer. kition-headless does the same with
 * the Kit Process Protocol's `fonts.*`, so the page and an agent's headless kit lay the document
 * out with the same faces (KHP A26).
 */

import type { KitFontFamilyEntry, KitFontUse, KitLentFace } from '@kition/kit-ui-protocol'

/** The engine's font hooks (`kition_kit::export_kit_document!`): static on the document class. */
export type KitFontHooks = {
  addFonts: (bytes: Uint8Array, lengths: Uint32Array, faces: Int32Array) => number
  setFontFamilies: ((families: string) => void) | null
}

/**
 * One round trip to the page: the families the host can lend when `list`, and the faces it lends
 * for `fontFamilies`. `failed` when the host did not answer: what was asked may be asked again.
 */
export type KitFontAsk = (request: { list: boolean; fontFamilies: KitFontUse[] }) => Promise<{ fontFamilies?: KitFontFamilyEntry[]; faces: KitLentFace[]; failed?: boolean }>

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

/**
 * The files of one `addFonts` call: each file once, one after another (faces of one collection
 * share its `bytes`), each file's length, and each file's face indices in turn, each list ended by
 * `-1`.
 */
export function packFaces(faces: readonly KitLentFace[]) {
  const files: { bytes: ArrayBuffer; indices: number[] }[] = []
  for (const face of faces) {
    const file = files.find((known) => known.bytes === face.bytes)
    if (file) file.indices.push(face.index)
    else files.push({ bytes: face.bytes, indices: [face.index] })
  }
  const bytes = new Uint8Array(files.reduce((sum, file) => sum + file.bytes.byteLength, 0))
  const lengths = new Uint32Array(files.length)
  const list: number[] = []
  let at = 0
  files.forEach((file, i) => {
    bytes.set(new Uint8Array(file.bytes), at)
    at += file.bytes.byteLength
    lengths[i] = file.bytes.byteLength
    list.push(...file.indices, -1)
  })
  return { bytes, lengths, faces: Int32Array.from(list) }
}

/** How often one use is asked for while the page or the host fails (`kition_kit::fonts::Asked::TRIES`). */
const TRIES = 3

/**
 * What one worker asked its page for: the families it can lend once, then each family once, and one
 * the page or the host failed to answer again the next time it is used, `TRIES` times in all.
 */
export class LentFonts {
  private listed = false
  /** Each use that was asked for and need not be again. */
  private readonly asked = new Set<string>()
  /** How often each use failed. */
  private readonly failures = new Map<string, number>()
  /** How many times the page answered what the host lends: an engine that knows more may use another family. */
  answered = 0

  constructor(private readonly ask: KitFontAsk) {}

  /**
   * Lends the engine what `uses` has that was not asked for yet; resolves once the engine has it
   * (or the page lent nothing). A page or host that fails lends nothing: the document keeps the
   * kit's own fonts, and the next use asks again. Answers how many faces the engine added.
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
      answer = { faces: [], failed: true }
    }
    if (answer.failed) this.failed(wanted, list && !answer.fontFamilies)
    else this.answered += 1
    if (list && answer.fontFamilies) {
      try {
        hooks.setFontFamilies?.(JSON.stringify(answer.fontFamilies))
      } catch {
        // An engine that cannot take the list offers its own fonts only.
      }
    }
    if (!answer.faces.length) return 0
    const { bytes, lengths, faces } = packFaces(answer.faces)
    try {
      return hooks.addFonts(bytes, lengths, faces)
    } catch {
      return 0
    }
  }

  /** The host did not answer for `uses` (or for its list): they are asked for again, `TRIES` times in all. */
  private failed(uses: readonly KitFontUse[], list: boolean) {
    const again = (id: string) => {
      const count = (this.failures.get(id) ?? 0) + 1
      this.failures.set(id, count)
      return count < TRIES
    }
    for (const id of uses.map(key)) if (again(id)) this.asked.delete(id)
    if (list && again('')) this.listed = false
  }
}
