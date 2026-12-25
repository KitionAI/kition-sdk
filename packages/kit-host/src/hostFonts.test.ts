import { expect, it } from 'vitest'
import { fontsOver } from './hostFonts'

const face = (font: string, weight: number, index: number) => ({ font, fontFamily: 'Mock Serif', weight, italic: false, index, byteLength: 4 })

it('reads each lent file once and hands its faces over without its name', async () => {
  const asked: string[] = []
  const fonts = fontsOver(async (path, init) => {
    asked.push(`${init?.method ?? 'GET'} ${path}${init?.body ? ` ${String(init.body)}` : ''}`)
    if (path === 'kits/fonts') return Response.json({ code: 0, data: { fontFamilies: [{ fontFamily: 'Mock Serif' }] } })
    if (path === 'kits/fonts/match') return Response.json({ code: 0, data: { faces: [face('font1', 400, 0), face('font1', 700, 1), face('font2', 900, 0)] } })
    return new Response(path)
  })
  expect(await fonts.list()).toEqual({ fontFamilies: [{ fontFamily: 'Mock Serif' }] })
  const { faces } = await fonts.match({ fontFamilies: [{ fontFamily: 'Mock Serif' }] })
  expect(faces.map(({ bytes, ...rest }) => ({ ...rest, bytes: new TextDecoder().decode(bytes) }))).toEqual([
    { fontFamily: 'Mock Serif', weight: 400, italic: false, index: 0, bytes: 'kits/fonts/font1' },
    { fontFamily: 'Mock Serif', weight: 700, italic: false, index: 1, bytes: 'kits/fonts/font1' },
    { fontFamily: 'Mock Serif', weight: 900, italic: false, index: 0, bytes: 'kits/fonts/font2' },
  ])
  expect(faces[0]!.bytes).toBe(faces[1]!.bytes)
  expect(asked).toEqual(['GET kits/fonts', 'POST kits/fonts/match {"fontFamilies":[{"fontFamily":"Mock Serif"}]}', 'GET kits/fonts/font1', 'GET kits/fonts/font2'])
})

it('fails when the server does, so the editor asks again', async () => {
  const fonts = fontsOver(async () => new Response('', { status: 503 }))
  await expect(fonts.match({ fontFamilies: [{ fontFamily: 'Mock Serif' }] })).rejects.toThrow('503')
})
