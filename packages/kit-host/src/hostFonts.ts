import type { KitFontFamilyEntry, KitLentFace } from '@kition/kit-ui-protocol'
import type { KitHostHandlers } from './index'

/** A face as the host's server names it: its file is read by `font`. */
type NamedFace = Omit<KitLentFace, 'bytes'> & { font: string }

/**
 * The handler `fonts` of a page whose server lends the fonts of its machine (kition-kits-http
 * `/kits/fonts`: `kition gateway` and Kition Desktop). `request` reaches the server's API with the
 * page's credential; its paths are relative (`kits/fonts`). A server that lends none answers no
 * family and no face.
 */
export function fontsOver(request: (path: string, init?: RequestInit) => Promise<Response>): NonNullable<KitHostHandlers['fonts']> {
  const answered = async (path: string, init?: RequestInit) => {
    const response = await request(path, init)
    if (!response.ok) throw new Error(`the fonts of this computer could not be read (${response.status})`)
    return response
  }
  const data = async <T,>(response: Response) => ((await response.json()) as { data: T }).data
  return {
    list: async () => data<{ fontFamilies: KitFontFamilyEntry[] }>(await answered('kits/fonts')),
    match: async ({ fontFamilies }) => {
      const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fontFamilies }) }
      const { faces } = await data<{ faces: NamedFace[] }>(await answered('kits/fonts/match', init))
      // Faces of one file share its bytes, so it crosses to the kit once.
      const names = [...new Set(faces.map((face) => face.font))]
      const read = async (font: string) => [font, await (await answered(`kits/fonts/${encodeURIComponent(font)}`)).arrayBuffer()] as const
      const files = new Map(await Promise.all(names.map(read)))
      return { faces: faces.map(({ font, fontFamily, weight, italic, index }) => ({ bytes: files.get(font)!, fontFamily, weight, italic, index })) }
    },
  }
}
