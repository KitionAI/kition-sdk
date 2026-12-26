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
    const added: { bytes: number[]; lengths: number[]; faces: number[] }[] = []
    const lists: string[] = []
    const hooks: KitFontHooks = {
      addFonts: (bytes, lengths, faces) => {
        added.push({ bytes: [...bytes], lengths: [...lengths], faces: [...faces] })
        return faces.filter((index) => index >= 0).length
      },
      setFontFamilies: (families) => void lists.push(families),
    }
    return { hooks, added, lists }
  }

  it('lists the families once, then asks for each family a document uses once, and gives the engine one batch', async () => {
    const collection = new Uint8Array([1, 2, 3]).buffer
    const ask = vi.fn<KitFontAsk>(async ({ fontFamilies }) => ({
      fontFamilies: [{ fontFamily: 'Test Song', localNames: ['测试宋体'] }],
      faces: fontFamilies.some((font) => font.fontFamily === 'Test Song')
        ? [{ ...face([], 0), bytes: collection }, { ...face([], 1), bytes: collection }]
        : [],
    }))
    const fonts = new LentFonts(ask)
    const { hooks, added, lists } = engine()

    expect(await fonts.lend([{ fontFamily: 'Test Song' }, { fontFamily: 'Test Song' }], hooks)).toBe(2)
    expect(ask).toHaveBeenCalledWith({ list: true, fontFamilies: [{ fontFamily: 'Test Song' }] })
    expect(lists).toEqual(['[{"fontFamily":"Test Song","localNames":["测试宋体"]}]'])
    expect(added, 'a collection once, with both faces').toEqual([{ bytes: [1, 2, 3], lengths: [3], faces: [0, 1, -1] }])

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

  it('asks again for what the host failed to answer, three times in all, and for nothing it answered', async () => {
    const asked: Parameters<KitFontAsk>[0][] = []
    let answers = 0
    const fonts = new LentFonts(async (request) => {
      asked.push(request)
      answers += 1
      if (answers === 1) throw new Error('the host is starting')
      return answers === 2 ? { faces: [], failed: true } : { fontFamilies: [], faces: request.fontFamilies.map(() => face([1])) }
    })
    const { hooks, added, lists } = engine()
    const song = { fontFamily: 'Test Song' }
    expect(await fonts.lend([song], hooks)).toBe(0)
    expect(await fonts.lend([song], hooks)).toBe(0)
    expect(await fonts.lend([song], hooks)).toBe(1)
    expect(asked, 'the list with it, since that failed too').toEqual([1, 2, 3].map(() => ({ list: true, fontFamilies: [song] })))
    expect([added.length, lists.length]).toEqual([1, 1])
    await fonts.lend([song], hooks)
    expect(asked, 'answered: never again').toHaveLength(3)

    const broken = vi.fn<KitFontAsk>(async () => ({ faces: [], failed: true }))
    const never = new LentFonts(broken)
    for (let i = 0; i < 6; i++) await never.lend([song], { ...hooks, setFontFamilies: null })
    expect(broken, 'a host that keeps failing is left alone').toHaveBeenCalledTimes(3)
  })

  it('reads only well-formed uses from the engine', () => {
    expect(parseFontUses('[{"fontFamily":"SimSun"},{"fontFamily":"Calibri","weight":700,"italic":true},{"weight":400},{"fontFamily":""},7]')).toEqual([
      { fontFamily: 'SimSun' },
      { fontFamily: 'Calibri', weight: 700, italic: true },
    ])
    expect(parseFontUses('not json')).toEqual([])
    expect(parseFontUses(undefined)).toEqual([])
  })

  it('packs each file once, one after another, with its length and its faces', () => {
    const shared = new Uint8Array([7, 8]).buffer
    const { bytes, lengths, faces } = packFaces([face([9]), { ...face([], 2), bytes: shared }, { ...face([], 4), bytes: shared }])
    expect([...bytes]).toEqual([9, 7, 8])
    expect([...lengths]).toEqual([1, 2])
    expect([...faces]).toEqual([0, -1, 2, 4, -1])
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
        fontFamilies: [{ fontFamily: 'SimSun', localNames: ['宋体'] }],
        faces: request.fontFamilies.map((font, i) => ({ bytes: new Uint8Array([i + 1]).buffer, fontFamily: font.fontFamily, weight: 400, italic: false, index: 0 })),
      }
    })
    const open = { method: 'open', manifest, name: 'a.notes', bytes: new TextEncoder().encode('SimSun').buffer as ArrayBuffer, lent: null, lendsFonts: true } as const
    await handle(open)
    await afterRequest(open)
    const module = (await loadKitModule(manifest)) as unknown as { lent: { families: unknown[]; added: { bytes: number[] }[] } }
    expect(module.lent.families).toEqual([[{ fontFamily: 'SimSun', localNames: ['宋体'] }]])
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

  it('lends what a command needs before it runs, for one command, for a batch and for a plan', async () => {
    const manifest: KitModuleManifest = {
      kitId: 'kit.commandFonts',
      base: pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href,
      module: 'lent_fonts_engine',
      documentClass: 'FontedDocument',
      runtime: 'ts-worker',
    }
    const { afterRequest, askFontsWith, beforeRequest, handle } = await import('./kitEngine.worker')
    const asked: Parameters<KitFontAsk>[0][] = []
    askFontsWith(async (request) => {
      asked.push(request)
      return { faces: request.fontFamilies.map((font) => ({ bytes: new Uint8Array([1]).buffer, fontFamily: font.fontFamily, weight: 400, italic: false, index: 0 })) }
    })
    const open = { method: 'open', manifest, name: 'a.notes', bytes: new TextEncoder().encode('SimSun').buffer as ArrayBuffer, lent: null, lendsFonts: true } as const
    await beforeRequest(open)
    await handle(open)
    await afterRequest(open)
    const module = (await loadKitModule(manifest)) as unknown as { lent: { added: unknown[]; atCommand: number[] } }
    const before = module.lent.added.length

    const add = { method: 'execute', command: 'page.addText', params: { fontFamily: 'KaiTi' } } as const
    await beforeRequest(add)
    await handle(add)
    expect(asked.at(-1)?.fontFamilies).toEqual([{ fontFamily: 'KaiTi' }])
    expect(module.lent.atCommand.at(-1), 'the engine had the font when the command ran').toBe(before + 1)

    // A command that names no font, or one the engine was lent, asks for nothing.
    const count = asked.length
    await beforeRequest({ method: 'execute', command: 'notes.anything', params: {} })
    await beforeRequest(add)
    expect(asked).toHaveLength(count)

    await beforeRequest({
      method: 'modelBatch',
      request: { ops: [{ op: 'set', id: 'n1' }, { op: 'command', id: 'page.addText', params: { fontFamily: 'FangSong' } }, { op: 'command', id: 'page.addText' }, null] },
    })
    expect(asked.at(-1)?.fontFamilies).toEqual([{ fontFamily: 'FangSong' }])
    // Its operations that are no command are asked about once, as the batch they are in.
    await beforeRequest({ method: 'modelBatch', request: { fontFamily: 'YouYuan', ops: [{ op: 'create', type: 'Text' }] } })
    expect(asked.at(-1)?.fontFamilies).toEqual([{ fontFamily: 'YouYuan' }])
    await beforeRequest({ method: 'premiseRead', name: 'plan', params: { action: 'begin', steps: [{ command: 'page.addText', params: { fontFamily: 'LiSu' } }] } })
    expect(asked.at(-1)?.fontFamilies, 'the steps of a plan, which run on a copy').toEqual([{ fontFamily: 'LiSu' }])
  })
})
