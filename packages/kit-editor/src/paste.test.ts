// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardFileDrops, pasteFromMenu, readClipboard, rememberPastePlace } from './paste'

/** jsdom has no DataTransfer: the part of it a paste and a drag use. */
class FakeTransfer {
  files: File[] = []
  private data = new Map<string, string>()
  dropEffect = 'copy'
  items = { add: (file: File) => void this.files.push(file) }
  get types() {
    return [...(this.files.length ? ['Files'] : []), ...this.data.keys()]
  }
  setData(type: string, value: string) {
    this.data.set(type, value)
  }
  getData(type: string) {
    return this.data.get(type) ?? ''
  }
}

/** A text blob as browsers give one (jsdom's Blob has no `text()`). */
const textBlob = (text: string) => Object.assign(new Blob([text]), { text: async () => text })

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer

function host(answer: unknown, served = true) {
  const service = vi.fn(async () => answer)
  return { hasService: (name: string) => served && name === 'clipboard.read', service } as never as Parameters<typeof readClipboard>[0] & { service: typeof service }
}

function webClipboard(items: Array<Record<string, Blob>> | Error, text?: string | Error) {
  const read = vi.fn(async () => {
    if (items instanceof Error) throw items
    return items.map((entry) => ({ types: Object.keys(entry), getType: async (type: string) => entry[type] }))
  })
  const readText = vi.fn(async () => {
    if (text instanceof Error) throw text
    return text ?? ''
  })
  Object.defineProperty(navigator, 'clipboard', { value: { read, readText }, configurable: true })
  return { read, readText }
}

/** Listens for `paste` on the document and answers what each event carried. */
function listen(cancel = true) {
  const heard: Array<{ target: EventTarget | null; files: File[]; text: string; html: string }> = []
  const onPaste = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData as unknown as FakeTransfer
    heard.push({ target: event.target, files: [...data.files], text: data.getData('text/plain'), html: data.getData('text/html') })
    if (cancel) event.preventDefault()
  }
  document.addEventListener('paste', onPaste)
  return { heard, stop: () => document.removeEventListener('paste', onPaste) }
}

beforeEach(() => {
  vi.stubGlobal('DataTransfer', FakeTransfer)
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('readClipboard', () => {
  it("takes the host's clipboard.read when offered: the copied file, not its icon", async () => {
    const web = webClipboard([{ 'image/png': new Blob([new Uint8Array(9)], { type: 'image/png' }) }])
    const served = host({ files: [{ name: 'photo.png', mime: 'image/png', bytes: PNG }], text: '/Users/a/photo.png' })
    const content = await readClipboard(served)
    expect(served.service).toHaveBeenCalledWith('clipboard.read', {})
    expect(content?.files.map((file) => [file.name, file.type, file.size])).toEqual([['photo.png', 'image/png', 4]])
    expect(content?.text).toBe('/Users/a/photo.png')
    expect(web.read).not.toHaveBeenCalled()
  })

  it('asks the web clipboard when the host offers no clipboard.read, refuses it or answers nonsense', async () => {
    const web = webClipboard([{ 'image/png': new Blob([new Uint8Array(2)], { type: 'image/png' }), 'text/html': textBlob('<b>x</b>'), 'text/plain': textBlob('x') }, { 'image/jpeg': new Blob([new Uint8Array(3)]) }])
    for (const answer of [host({}, false), Object.assign(host(null), { service: vi.fn(async () => Promise.reject(new Error('no-gesture'))) }), host({ files: 'x' })]) {
      const content = await readClipboard(answer)
      expect(content?.files.map((file) => [file.name, file.type])).toEqual([['image.png', 'image/png'], ['image-2.jpg', 'image/jpeg']])
      expect(content).toMatchObject({ text: 'x', html: '<b>x</b>' })
    }
    expect(web.read).toHaveBeenCalledTimes(3)
  })

  it('falls back to plain text when the web clipboard refuses read(), and answers null when nothing can be read', async () => {
    webClipboard(new Error('NotAllowedError'), 'plain')
    expect(await readClipboard(null)).toEqual({ files: [], text: 'plain' })
    webClipboard(new Error('NotAllowedError'), new Error('NotAllowedError'))
    expect(await readClipboard(null)).toBeNull()
  })
})

describe('pasteFromMenu', () => {
  it('hands the clipboard to the focused element as a paste event, as Cmd+V does', async () => {
    const canvas = document.body.appendChild(document.createElement('div'))
    canvas.tabIndex = 0
    canvas.focus()
    const served = host({ files: [{ name: 'photo.png', mime: 'image/png', bytes: PNG }], text: 'photo.png', html: '<img>' })
    const { heard, stop } = listen()
    expect(await pasteFromMenu(served)).toBe(true)
    expect(heard).toHaveLength(1)
    expect(heard[0].target).toBe(canvas)
    expect(heard[0].files.map((file) => file.name)).toEqual(['photo.png'])
    expect(heard[0]).toMatchObject({ text: 'photo.png', html: '<img>' })
    stop()
  })

  it('goes to the given target, and is cancelable and bubbles', async () => {
    const target = document.body.appendChild(document.createElement('section'))
    const { heard, stop } = listen()
    expect(await pasteFromMenu(host({ files: [], text: 'hi' }), target)).toBe(true)
    expect(heard[0]).toMatchObject({ target, text: 'hi' })
    stop()
  })

  it('skips the menu that ran the command: where the person last was, else the text sink', async () => {
    const stopRemember = rememberPastePlace(window)
    const sink = document.body.appendChild(document.createElement('textarea'))
    sink.className = 'kui-text-sink'
    const canvas = document.body.appendChild(document.createElement('div'))
    canvas.tabIndex = 0
    const menu = document.body.appendChild(document.createElement('div'))
    menu.setAttribute('role', 'menu')
    const item = menu.appendChild(document.createElement('div'))
    item.setAttribute('role', 'menuitem')
    item.tabIndex = -1
    const { heard, stop } = listen()
    canvas.focus()
    item.focus()
    await pasteFromMenu(host({ files: [], text: 'a' }))
    expect(heard[0].target).toBe(canvas)
    stopRemember()
    canvas.remove()
    item.focus()
    await pasteFromMenu(host({ files: [], text: 'b' }))
    expect(heard[1].target).toBe(sink)
    stop()
  })

  it('puts the text into a field when no handler took the paste', async () => {
    const field = document.body.appendChild(document.createElement('input'))
    field.value = 'ab'
    field.focus()
    field.setSelectionRange(1, 1)
    const input = vi.fn()
    field.addEventListener('input', input)
    const { stop } = listen(false)
    expect(await pasteFromMenu(host({ files: [], text: 'X' }))).toBe(true)
    expect(field.value).toBe('aXb')
    expect(input).toHaveBeenCalled()
    stop()
  })

  it('answers false when the clipboard is empty or nothing took the paste, so the kit pastes its own copy', async () => {
    const canvas = document.body.appendChild(document.createElement('div'))
    const { heard, stop } = listen(false)
    expect(await pasteFromMenu(host({ files: [] }), canvas)).toBe(false)
    expect(heard).toHaveLength(0)
    expect(await pasteFromMenu(host({ files: [], text: 'x' }), canvas)).toBe(false)
    expect(heard).toHaveLength(1)
    webClipboard(new Error('denied'), new Error('denied'))
    expect(await pasteFromMenu(null, canvas)).toBe(false)
    stop()
  })
})

describe('guardFileDrops', () => {
  /** A drag event as the browser fires it, carrying `types`. */
  function drag(type: 'dragover' | 'drop', files: boolean) {
    const data = new FakeTransfer()
    if (files) data.files.push(new File(['x'], 'a.pdf'))
    else data.setData('text/plain', 'x')
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: data })
    return event as DragEvent & { dataTransfer: FakeTransfer }
  }

  it('refuses a file dragged or dropped where the kit takes none, so the frame never opens it', () => {
    const stop = guardFileDrops(window)
    const place = document.body.appendChild(document.createElement('div'))
    const over = drag('dragover', true)
    place.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)
    expect(over.dataTransfer.dropEffect).toBe('none')
    const drop = drag('drop', true)
    place.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    // Dragged text keeps the browser's own handling (a field takes it).
    const text = drag('drop', false)
    place.dispatchEvent(text)
    expect(text.defaultPrevented).toBe(false)
    stop()
    const after = drag('drop', true)
    place.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })

  it("leaves a kit's drop target alone, on an element, the document or the window, added before or after it", () => {
    const stop = guardFileDrops(window)
    const target = document.body.appendChild(document.createElement('div'))
    const outside = document.body.appendChild(document.createElement('div'))
    const took: string[] = []
    const take = (where: string) => (event: Event) => {
      const files = (event as DragEvent).dataTransfer as unknown as FakeTransfer
      // A kit's target takes the drag: it cancels the event and says how it takes it.
      if (event.target !== target) return
      event.preventDefault()
      files.dropEffect = 'copy'
      took.push(`${where}:${event.type}:${event.defaultPrevented}`)
    }
    target.addEventListener('dragover', take('element'))
    document.addEventListener('drop', take('document'))
    // Added after the guard, on the window too: it still runs before the guard decides.
    const late = (event: Event) => {
      if (event.target === target && event.type === 'dragover') took.push(`window:${event.defaultPrevented}`)
    }
    window.addEventListener('dragover', late)
    const over = drag('dragover', true)
    target.dispatchEvent(over)
    expect(over.dataTransfer.dropEffect).toBe('copy')
    const drop = drag('drop', true)
    target.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(took).toEqual(['element:dragover:true', 'window:true', 'document:drop:true'])
    // Beside the kit's target the guard refuses the drag.
    const beside = drag('dragover', true)
    outside.dispatchEvent(beside)
    expect(beside.dataTransfer.dropEffect).toBe('none')
    window.removeEventListener('dragover', late)
    stop()
  })

  it('runs after a window listener the kit added later that cancels the drag itself', () => {
    const stop = guardFileDrops(window)
    const target = document.body.appendChild(document.createElement('div'))
    // It cancels the drag and leaves the effect the browser chose (copy): had the guard run first,
    // the effect would be none and the drop would never come.
    const accept = (event: Event) => event.preventDefault()
    window.addEventListener('dragover', accept)
    const over = drag('dragover', true)
    target.dispatchEvent(over)
    expect(over.dataTransfer.dropEffect).toBe('copy')
    window.removeEventListener('dragover', accept)
    stop()
  })

  it('lets a file input take a dropped file', () => {
    const stop = guardFileDrops(window)
    const input = document.body.appendChild(document.createElement('input'))
    input.type = 'file'
    const drop = drag('drop', true)
    input.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(false)
    stop()
  })
})
