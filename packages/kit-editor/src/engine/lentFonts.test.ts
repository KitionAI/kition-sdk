// @vitest-environment jsdom
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { loadKitModule, type KitModuleManifest } from './kitModule'
import { LentFonts, packFaces, parseFontUses, type KitFontAsk, type KitFontHooks } from './lentFonts'

/** Engine contract E9b, the page's side: what a worker asks its page for, and what the engine gets. */
describe('lent fonts', () => {
  const face = (bytes: number[], index = 0) => ({ bytes: new Uint8Array(bytes).buffer, fontFamily: 'Test Song', weight: 400, italic: false, index })

  function engine() {
    const added: { bytes: number[]; lengths: number[]; indices: number[] }[] = []
    const lists: string[] = []
    const hooks: KitFontHooks = {
      addFonts: (bytes, lengths, indices) => {
        added.push({ bytes: [...bytes], lengths: [...lengths], indices: [...indices] })
        return lengths.length
      },
      setFontFamilies: (families) => void lists.push(families),
    }
    return { hooks, added, lists }
  }

  it('lists the families once, then asks for each family a document uses once, and gives the engine one batch', async () => {
    const ask = vi.fn<KitFontAsk>(async ({ fontFamilies }) => ({
      fontFamilies: [{ fontFamily: 'Test Song', localName: '测试宋体' }],
      faces: fontFamilies.some((font) => font.fontFamily === 'Test Song') ? [face([1, 2, 3], 0), face([1, 2, 3], 1)] : [],
    }))
    const fonts = new LentFonts(ask)
    const { hooks, added, lists } = engine()

    expect(await fonts.lend([{ fontFamily: 'Test Song' }, { fontFamily: 'Test Song' }], hooks)).toBe(2)
    expect(ask).toHaveBeenCalledWith({ list: true, fontFamilies: [{ fontFamily: 'Test Song' }] })
    expect(lists).toEqual(['[{"fontFamily":"Test Song","localName":"测试宋体"}]'])
    expect(added).toEqual([{ bytes: [1, 2, 3, 1, 2, 3], lengths: [3, 3], indices: [0, 1] }])

    // Nothing new: the page is not asked again.
    expect(await fonts.lend([{ fontFamily: 'Test Song' }], hooks)).toBe(0)
    expect(ask).toHaveBeenCalledTimes(1)
    // A new family (a bold of it counts as another use): only it is asked for, without the list.
    await fonts.lend([{ fontFamily: 'Test Song' }, { fontFamily: 'Test Song', weight: 700 }], hooks)
    expect(ask).toHaveBeenLastCalledWith({ list: false, fontFamilies: [{ fontFamily: 'Test Song', weight: 700 }] })
  })

  it('keeps the kit fonts when the page or the host fails', async () => {
    const fonts = new LentFonts(async () => {
      throw new Error('the host is gone')
    })
    const { hooks, added } = engine()
    expect(await fonts.lend([{ fontFamily: 'Test Song' }], hooks)).toBe(0)
    expect(added).toEqual([])
  })

  it('reads only well-formed uses from the engine', () => {
    expect(parseFontUses('[{"fontFamily":"SimSun"},{"fontFamily":"Calibri","weight":700,"italic":true},{"weight":400},{"fontFamily":""},7]')).toEqual([
      { fontFamily: 'SimSun' },
      { fontFamily: 'Calibri', weight: 700, italic: true },
    ])
    expect(parseFontUses('not json')).toEqual([])
    expect(parseFontUses(undefined)).toEqual([])
  })

  it('packs the files one after another with their lengths and faces', () => {
    const { bytes, lengths, indices } = packFaces([face([9]), face([7, 8], 2)])
    expect([...bytes]).toEqual([9, 7, 8])
    expect([...lengths]).toEqual([1, 2])
    expect([...indices]).toEqual([0, 2])
  })
})

describe('a worker with an engine that takes lent fonts', () => {
  it('lends what the document uses once it opened and what a command made it use, before the next request', async () => {
    const manifest: KitModuleManifest = {
      kitId: 'kit.lentFonts',
      base: pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href,
      module: 'lent_fonts_engine',
      documentClass: 'FontedDocument',
      runtime: 'ts-worker',
    }
    const { afterRequest, askFontsWith, handle } = await import('./kitEngine.worker')
    const asked: Parameters<KitFontAsk>[0][] = []
    askFontsWith(async (request) => {
      asked.push(request)
      return {
        fontFamilies: [{ fontFamily: 'SimSun', localName: '宋体' }],
        faces: request.fontFamilies.map((font, i) => ({ bytes: new Uint8Array([i + 1]).buffer, fontFamily: font.fontFamily, weight: 400, italic: false, index: 0 })),
      }
    })
    const open = { method: 'open', manifest, name: 'a.notes', bytes: new TextEncoder().encode('SimSun').buffer as ArrayBuffer, lent: null, lendsFonts: true } as const
    await handle(open)
    await afterRequest(open)
    const module = (await loadKitModule(manifest)) as unknown as { lent: { families: unknown[]; added: { bytes: number[] }[] } }
    expect(module.lent.families).toEqual([[{ fontFamily: 'SimSun', localName: '宋体' }]])
    expect(asked).toEqual([{ list: true, fontFamilies: [{ fontFamily: 'SimSun' }] }])
    expect(module.lent.added.map((call) => call.bytes)).toEqual([[1]])

    const execute = { method: 'execute', command: 'notes.anything', params: {} } as const
    await handle(execute)
    await afterRequest(execute)
    expect(asked.at(-1)).toEqual({ list: false, fontFamilies: [{ fontFamily: 'Late Serif' }] })
    expect(module.lent.added).toHaveLength(2)

    // A read asks for nothing.
    const render = { method: 'render', x: 0, y: 0, scale: 1, width: 1, height: 1 } as const
    await afterRequest(render)
    expect(asked).toHaveLength(2)
  })
})
