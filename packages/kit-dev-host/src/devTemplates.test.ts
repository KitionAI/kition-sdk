// The development host's templates (KitTemplates 1.0 section 5): template.list from the page's
// templates and the saved ones, template.read from a package file or bytes (an unknown id is
// not-found), and template.save confirmed first, a declined save cancelled.
import { describe, expect, it } from 'vitest'
import { DevTemplates } from './devTemplates'

const reason = (promise: Promise<unknown>) => promise.then(() => null, (error: { data?: { reason?: string } }) => error.data?.reason)

describe('development host templates', () => {
  it('lists the templates, reads one from its URL or bytes, and answers not-found for an unknown id', async () => {
    const fetched: string[] = []
    const templates = new DevTemplates(
      [
        { id: 'letter', name: 'Letter', url: './templates/Letter.dotx', thumbnail: 'data:image/png;base64,iVBORw0KGgo=', category: 'Office' },
        { id: 'memo', name: 'Memo.docx', bytes: new Uint8Array([7]).buffer },
      ],
      { fetch: async (url) => (fetched.push(url), new Response(new Uint8Array([1, 2]))) },
    )
    expect(templates.list()).toEqual({ templates: [{ id: 'letter', name: 'Letter', thumbnail: 'data:image/png;base64,iVBORw0KGgo=', category: 'Office' }, { id: 'memo', name: 'Memo.docx' }] })
    const letter = await templates.read({ id: 'letter' })
    expect(letter.name).toBe('Letter.dotx')
    expect([...new Uint8Array(letter.bytes)]).toEqual([1, 2])
    expect(fetched).toEqual(['./templates/Letter.dotx'])
    expect((await templates.read({ id: 'memo' })).name).toBe('Memo.docx')
    expect(await reason(templates.read({ id: 'nope' }))).toBe('not-found')
    expect(templates.requests.map((request) => request.service)).toEqual(['template.list', 'template.read', 'template.read', 'template.read'])
  })

  it('saves a template once confirmed and lists it afterwards; a declined save is cancelled', async () => {
    const templates = new DevTemplates([])
    expect(await templates.save({ name: 'Mine.docx', bytes: new ArrayBuffer(3) })).toEqual({ id: 'saved-1' })
    expect(templates.saved.map(({ id, name, bytes }) => ({ id, name, size: bytes.byteLength }))).toEqual([{ id: 'saved-1', name: 'Mine.docx', size: 3 }])
    expect(templates.list().templates).toEqual([{ id: 'saved-1', name: 'Mine.docx' }])
    templates.saveAnswer = false
    expect(await reason(templates.save({ name: 'Other.docx', bytes: new ArrayBuffer(1) }))).toBe('cancelled')
    // A person names it in the host's dialog: the kit's name is only a suggestion (UI-V5).
    const named = new DevTemplates([], { confirm: async (name) => `Team ${name}` })
    await named.save({ name: 'Plan.docx', bytes: new ArrayBuffer(1) })
    expect(named.saved[0]!.name).toBe('Team Plan.docx')
    expect(await reason(new DevTemplates([], { confirm: async () => null }).save({ name: 'x.docx', bytes: new ArrayBuffer(1) }))).toBe('cancelled')
  })
})
