// @vitest-environment jsdom
// The development host's files for a person at the page (KitFiles 1.2): a save asks for a name,
// what the kit writes is downloaded too, and files/openDocument opens in a new tab of the page.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openFileSession, type MountOptions } from '@kition/kit-host'

const mounted = vi.hoisted(() => ({ calls: [] as Array<{ options: MountOptions }> }))
vi.mock('@kition/kit-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kition/kit-host')>()),
  mountKit: async (_frame: HTMLIFrameElement, options: MountOptions) => {
    mounted.calls.push({ options })
    return { kit: { id: 'kit.test', version: '1' }, capabilities: [], close: vi.fn(), configure: vi.fn(), setTheme: vi.fn(), peersChanged: vi.fn() }
  },
}))

const { startDevHost } = await import('./index')
const { DocumentHandoff, OPEN_DOCUMENT_PARAM, downloadBytes } = await import('./devFiles')

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)
const manifest = { read: ['pdf'], create: ['pdf', 'png'], folders: true }

function page(search: string) {
  Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
  document.body.innerHTML = '<header><span id="status"></span></header><iframe id="kit"></iframe><input id="file" type="file">'
  history.replaceState(null, '', `/dev.html${search}`)
}

/** The editor's side of the files the development host serves, as the kit's requests reach it. */
async function opened(search: string) {
  page(search)
  startDevHost({ kitFiles: manifest })
  await window.devHost.open('talks/Deck.pdf', encode('%PDF-deck'))
  const files = mounted.calls.at(-1)!.options.files!
  return openFileSession({ ...files, gesture: () => true })
}

/** Answers the name prompt the next save or folder pick shows. */
async function answerName(name: string | null) {
  await vi.waitFor(() => expect(document.querySelector('[data-dev-host-name]')).not.toBeNull())
  const overlay = document.querySelector('[data-dev-host-name]')!
  if (name === null) return (overlay.querySelector('[data-action="cancel"]') as HTMLButtonElement).click()
  ;(overlay.querySelector('input') as HTMLInputElement).value = name
  ;(overlay.querySelector('form') as HTMLFormElement).requestSubmit()
}

afterEach(() => {
  mounted.calls = []
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('files for a person at the development host', () => {
  it('a save asks for the name beside the document, and the file written is listed (and downloaded)', async () => {
    const files = await opened('?pick=chooser&download=0')
    const picking = files.serve('files/pick', { purpose: 'Save a copy', mode: 'save', accept: ['pdf'], suggestedName: 'Deck copy.pdf' })
    await vi.waitFor(() => expect((document.querySelector('[data-dev-host-name] input') as HTMLInputElement | null)?.value).toBe('Deck copy.pdf'))
    await answerName('Final.pdf')
    const [target] = (await picking).files
    expect(target).toMatchObject({ name: 'Final.pdf', rights: ['create'] })
    await files.serve('files/write', { handle: target!.handle, bytes: encode('%PDF-final'), offset: 0, final: true })
    expect(decode(window.devHost.files.get('talks/Final.pdf')!.bytes)).toBe('%PDF-final')
    expect(window.devHost.downloads).toEqual([{ path: 'talks/Final.pdf', size: 10 }])
    // Cancelled: nothing chosen.
    const again = files.serve('files/pick', { purpose: 'Save a copy', mode: 'save', accept: ['pdf'], suggestedName: 'x.pdf' })
    await answerName(null)
    expect((await again).files).toEqual([])
  })

  it('a folder pick makes a new folder beside the document, and files go into it', async () => {
    const files = await opened('?pick=chooser&download=0')
    const picking = files.serve('files/pick', { purpose: 'Extract pages', mode: 'folder', accept: ['pdf'] })
    await answerName('Pages')
    const [folder] = (await picking).files
    expect(folder).toMatchObject({ kind: 'folder', name: 'Pages', rights: ['read', 'create'] })
    const page1 = await files.serve('files/create', { suggestedName: 'Page 1.pdf', folder: folder!.handle })
    await files.serve('files/write', { handle: page1.handle, bytes: encode('%PDF-1'), offset: 0, final: true })
    expect(window.devHost.downloads.map((file) => file.path)).toEqual(['talks/Pages/Page 1.pdf'])
  })

  it('downloads what the kit writes when download is on', async () => {
    const download = vi.fn()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      download(this.download)
    })
    const files = await opened('?download=1')
    const out = await files.serve('files/create', { suggestedName: 'Export.png' })
    await files.serve('files/write', { handle: out.handle, bytes: encode('png'), offset: 0, final: true })
    expect(download).toHaveBeenCalledWith('Export.png')
    downloadBytes('a.pdf', new Uint8Array([1]))
    expect(download).toHaveBeenLastCalledWith('a.pdf')
  })
})

describe('files/openDocument at the development host', () => {
  it('opens the bytes in a new tab of the page, which claims them once', async () => {
    const files = await opened('?download=0')
    expect(files.capabilities).toContain('files-open')
    const addresses: string[] = []
    vi.spyOn(window, 'open').mockImplementation((url) => (addresses.push(String(url)), {} as Window))
    expect(await files.serve('files/openDocument', { bytes: encode('%PDF-pages'), name: 'Pages 2-3.pdf', mime: 'application/pdf' })).toEqual({ opened: true })
    expect(window.devHost.openedDocuments).toEqual([{ name: 'Pages 2-3.pdf', size: 10, mime: 'application/pdf', placement: 'tab', file: false }])
    const token = new URL(addresses[0]!).searchParams.get(OPEN_DOCUMENT_PARAM)!
    expect(token).toBeTruthy()
    const tab = new DocumentHandoff()
    const handed = await tab.claim(token)
    expect({ name: handed?.name, text: decode(handed!.bytes) }).toEqual({ name: 'Pages 2-3.pdf', text: '%PDF-pages' })
    expect(await tab.claim(token, 100)).toBeNull()
    tab.close()
  })

  it('offers a button when the browser blocks the tab, and opens it from the click', async () => {
    const files = await opened('?download=0')
    const open = vi.spyOn(window, 'open').mockReturnValueOnce(null).mockReturnValueOnce({} as Window)
    const answer = files.serve('files/openDocument', { bytes: encode('%PDF'), name: 'Copy.pdf' })
    await vi.waitFor(() => expect(document.querySelector('[data-dev-host-open] button')).not.toBeNull())
    ;(document.querySelector('[data-dev-host-open] button') as HTMLButtonElement).click()
    expect(await answer).toEqual({ opened: true })
    expect(open).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-dev-host-open]')).toBeNull()
  })

  it('a tab opened for a document opens what the other tab hands over', async () => {
    const maker = new DocumentHandoff()
    const token = maker.offer({ name: 'Pages 2-3.pdf', bytes: encode('%PDF-pages') })
    page(`?${OPEN_DOCUMENT_PARAM}=${token}`)
    startDevHost({ kitFiles: manifest, sample: './sample/Sample.pdf' })
    await vi.waitFor(() => expect(mounted.calls).toHaveLength(1))
    expect(mounted.calls[0]!.options.document.path).toBe('Pages 2-3.pdf')
    expect(decode(mounted.calls[0]!.options.document.bytes!)).toBe('%PDF-pages')
    maker.close()
  })
})
