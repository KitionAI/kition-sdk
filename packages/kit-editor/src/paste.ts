/**
 * Paste from a kit's own menu, and files dropped where the kit takes none.
 *
 * A page script cannot start a trusted paste (`execCommand('paste')` is refused), and the web
 * clipboard API (`navigator.clipboard.read()`) answers a file copied in a file manager as the
 * file's icon. `pasteFromMenu` reads the clipboard through the host's `clipboard.read` service
 * (Kit UI protocol section 7k) when the host offers it, else through the web clipboard API, and
 * hands what it read to the kit as a `paste` event, so the kit's own paste handling (the one
 * Cmd+V reaches) takes it.
 *
 * `guardFileDrops` (installed by `connectHost`) refuses a file dragged over or dropped on the
 * frame where no handler of the kit took it, so the browser never opens the file in place of the
 * editor (UI-K4).
 */
import { parseClipboardContent } from '@kition/kit-ui-protocol'
import type { HostConnection } from './host'

/** What the clipboard holds, as a `paste` event's `clipboardData` carries it. */
export type KitClipboard = { files: File[]; text?: string; html?: string }

type ClipboardHost = Pick<HostConnection, 'hasService' | 'service'>

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/avif': 'avif' }

/** A name for a picture the web clipboard gives without one: `image.png`, `image-2.png`, ... */
function pictureName(mime: string, index: number) {
  const extension = EXTENSIONS[mime] ?? (mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin')
  return `image${index > 0 ? `-${index + 1}` : ''}.${extension}`
}

const empty = (content: KitClipboard) => !content.files.length && !content.text && !content.html

/** The clipboard through the host's `clipboard.read`, or `null` when the host does not give it. */
async function readThroughHost(host: ClipboardHost | null | undefined): Promise<KitClipboard | null> {
  if (!host?.hasService?.('clipboard.read')) return null
  try {
    const content = parseClipboardContent(await host.service('clipboard.read', {}))
    if (!content) return null
    const files = content.files.map((file) => new File([file.bytes], file.name, { type: file.mime }))
    return { files, ...(content.text ? { text: content.text } : {}), ...(content.html ? { html: content.html } : {}) }
  } catch {
    // Refused (no gesture, cancelled) or failed: the web clipboard API is asked instead.
    return null
  }
}

/** The clipboard through the web clipboard API: pictures, plain text and HTML; `null` when unreadable. */
async function readThroughBrowser(): Promise<KitClipboard | null> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard) return null
  if (typeof clipboard.read === 'function') {
    try {
      const content: KitClipboard = { files: [] }
      for (const item of await clipboard.read()) {
        for (const type of item.types) {
          if (type.startsWith('image/')) {
            const blob = await item.getType(type)
            content.files.push(new File([blob], pictureName(type, content.files.length), { type }))
          } else if (type === 'text/plain' && content.text === undefined) {
            content.text = await (await item.getType(type)).text()
          } else if (type === 'text/html' && content.html === undefined) {
            content.html = await (await item.getType(type)).text()
          }
        }
      }
      if (!content.text) delete content.text
      if (!content.html) delete content.html
      if (!empty(content)) return content
    } catch {
      // Not permitted, or a type the browser cannot give: plain text may still be readable.
    }
  }
  if (typeof clipboard.readText === 'function') {
    try {
      const text = await clipboard.readText()
      return text ? { files: [], text } : { files: [] }
    } catch {
      return null
    }
  }
  return null
}

/**
 * What the system clipboard holds: through the host's `clipboard.read` when it offers it (the
 * copied files themselves), else the web clipboard API (pictures, plain text, HTML; a copied file
 * comes as its icon there). `null` when neither can be read. Call it from a person's gesture.
 */
export async function readClipboard(host?: ClipboardHost | null): Promise<KitClipboard | null> {
  return (await readThroughHost(host)) ?? (await readThroughBrowser())
}

const MENU = '[role="menu"],[role="menubar"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="toolbar"],[role="tablist"],[role="tab"]'

/** An element a paste can go to: not the page itself, a button, or a menu, ribbon or tab that ran the command. */
function placeFor(element: Element | null): Element | null {
  if (!element || element === element.ownerDocument.body || element === element.ownerDocument.documentElement) return null
  if (element instanceof HTMLButtonElement || element.closest(MENU)) return null
  return element
}

/** The last place a paste could go to, per window (`rememberPastePlace`). */
const remembered = new WeakMap<Window, WeakRef<Element>>()

/**
 * Remembers where the person last was (the canvas, the text sink, a field), so a Paste from a
 * menu that moved focus to itself still reaches it. `connectHost` installs it; answers its removal.
 */
export function rememberPastePlace(target: Window = window): () => void {
  const onFocus = (event: FocusEvent) => {
    const place = event.target instanceof Element ? placeFor(event.target) : null
    if (place) remembered.set(target, new WeakRef(place))
  }
  target.addEventListener('focusin', onFocus, true)
  return () => target.removeEventListener('focusin', onFocus, true)
}

/** Where a Paste from a menu goes: the focused element, else where the person last was, else the text sink, else the page. */
function pastePlace(): EventTarget {
  const focused = placeFor(document.activeElement)
  if (focused) return focused
  const last = remembered.get(window)?.deref()
  if (last?.isConnected) return last
  return document.querySelector('.kui-text-sink') ?? document.body ?? document
}

/** `content` as a paste's `clipboardData`, made in this page; `null` where the browser cannot. */
function transferOf(content: KitClipboard): DataTransfer | null {
  if (typeof DataTransfer === 'undefined') return null
  const data = new DataTransfer()
  for (const file of content.files) data.items.add(file)
  if (content.text) data.setData('text/plain', content.text)
  if (content.html) data.setData('text/html', content.html)
  return data
}

/** A `paste` event carrying `data`, as Cmd+V's (it bubbles, a handler cancels it). */
function pasteEvent(data: DataTransfer): Event {
  const init = { bubbles: true, cancelable: true, composed: true }
  const event = typeof ClipboardEvent === 'function' ? new ClipboardEvent('paste', { ...init, clipboardData: data }) : new Event('paste', init)
  // A browser that leaves the init's `clipboardData` out still hands the kit's handlers the data.
  if ((event as ClipboardEvent).clipboardData !== data) Object.defineProperty(event, 'clipboardData', { value: data, configurable: true })
  return event
}

/** Puts `text` into a text field nobody's handler took the paste for, as a native paste would. */
function insertIntoField(place: EventTarget, text: string) {
  if (place instanceof HTMLInputElement || place instanceof HTMLTextAreaElement) {
    if (place.readOnly || place.disabled) return false
    if (place instanceof HTMLInputElement && !/^(?:text|search|url|tel|email|password|number)$/.test(place.type)) return false
    if (document.activeElement === place && typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return true
    const start = place.selectionStart ?? place.value.length
    const end = place.selectionEnd ?? start
    place.setRangeText(text, start, end, 'end')
    place.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  if (place instanceof HTMLElement && place.isContentEditable && document.activeElement === place) return typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)
  return false
}

/**
 * Edit ▸ Paste from a kit's own menu, ribbon or context menu. Reads the clipboard (`readClipboard`:
 * the host's `clipboard.read` when offered, so a file copied in a file manager arrives as the file,
 * not its icon) and dispatches a `paste` event carrying it (files, `text/plain`, `text/html`) on
 * `target`, else the focused element, else where the person last was, else the text sink: the
 * kit's paste handler takes it exactly as it takes Cmd+V. A text field nobody's handler took it
 * for gets the text. Call it from the command's click or key handler.
 *
 * Answers whether the paste was taken (a handler cancelled the event, or a field got the text).
 * `false` when the clipboard is empty or unreadable or nothing took it: a kit then pastes its own
 * copy (its engine's `edit.paste`).
 */
export async function pasteFromMenu(host?: ClipboardHost | null, target?: EventTarget | null): Promise<boolean> {
  const content = await readClipboard(host)
  if (!content || empty(content)) return false
  const data = transferOf(content)
  if (!data) return false
  const place = target ?? pastePlace()
  if (!place.dispatchEvent(pasteEvent(data))) return true
  return content.text ? insertIntoField(place, content.text) : false
}

const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')

/**
 * Refuses a file dragged over or dropped on the page where no handler of the kit took it (none
 * called `preventDefault`), so the browser never opens the file in place of the editor (UI-K4).
 * It runs after every other handler of the event: an element's, the document's, and the window's
 * own, even one added after it, so a kit's drop target keeps working as before; over a place that
 * takes none the cursor shows that nothing is dropped there. A file input keeps its own drop, and
 * dragged text and objects are left alone. A handler that stops the event's propagation without
 * cancelling it leaves it to the browser. `connectHost` installs it; answers its removal.
 */
export function guardFileDrops(target: Window = window): () => void {
  const settle = (event: Event) => {
    const drag = event as DragEvent
    if (drag.defaultPrevented || !carriesFiles(drag)) return
    const element = drag.target as { tagName?: string; type?: string } | null
    if (element?.tagName === 'INPUT' && element.type === 'file') return
    drag.preventDefault()
    if (drag.type === 'dragover' && drag.dataTransfer) drag.dataTransfer.dropEffect = 'none'
  }
  // Added again as each event starts (capture), so it is the window's last listener when the
  // event bubbles back to it: after the kit's own, whenever they were added.
  const last = (event: Event) => {
    target.removeEventListener(event.type, settle)
    target.addEventListener(event.type, settle)
  }
  const types = ['dragover', 'drop'] as const
  for (const type of types) {
    target.addEventListener(type, last, true)
    target.addEventListener(type, settle)
  }
  return () => {
    for (const type of types) {
      target.removeEventListener(type, last, true)
      target.removeEventListener(type, settle)
    }
  }
}
