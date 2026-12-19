/**
 * What the development host does with files for a person at the page (KitFiles 1.2): a save
 * dialog for `files/pick` to save and choose a folder (a name in the workspace, beside the
 * document), a download of every file the kit writes, and `files/openDocument` in a new tab of the
 * development host, which takes the bytes from this one over a `BroadcastChannel`.
 */
import type { DevHostStrings } from './workspace'

/**
 * Asks the person for a name (a file to save, a folder to save into): an overlay
 * `[data-dev-host-name]` with a text field, OK and Cancel. Answers the name; null when cancelled.
 */
export function askName(request: { title: string; value: string; purpose?: string }, strings: Pick<DevHostStrings, 'cancel' | 'save'>): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.dataset.devHostName = ''
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35);font:13px system-ui,sans-serif'
    const form = document.createElement('form')
    form.style.cssText = 'background:#fff;color:#1a1a1a;border-radius:8px;padding:16px;min-width:320px;display:flex;flex-direction:column;gap:8px;box-shadow:0 8px 32px rgba(0,0,0,.3)'
    const title = document.createElement('strong')
    title.textContent = `${request.title}${request.purpose ? ` · ${request.purpose}` : ''}`
    const field = document.createElement('input')
    field.type = 'text'
    field.value = request.value
    field.setAttribute('aria-label', request.title)
    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.dataset.action = 'cancel'
    cancel.textContent = strings.cancel
    const ok = document.createElement('button')
    ok.type = 'submit'
    ok.dataset.action = 'ok'
    ok.textContent = strings.save
    actions.append(cancel, ok)
    form.append(title, field, actions)
    overlay.append(form)
    const finish = (name: string | null) => {
      overlay.remove()
      document.removeEventListener('keydown', onKey, true)
      resolve(name)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish(null)
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const name = field.value.trim()
      finish(name ? name.split(/[\\/]/).pop() || null : null)
    })
    cancel.addEventListener('click', () => finish(null))
    document.addEventListener('keydown', onKey, true)
    document.body.append(overlay)
    field.focus()
    const dot = request.value.lastIndexOf('.')
    field.setSelectionRange(0, dot > 0 ? dot : request.value.length)
  })
}

/** Saves `bytes` to the computer's Downloads as `name` (a link clicked for the person). */
export function downloadBytes(name: string, bytes: ArrayBuffer | Uint8Array, mime = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** The query parameter a development host tab opened for `files/openDocument` carries: the hand-off's token. */
export const OPEN_DOCUMENT_PARAM = 'open-document'
const CHANNEL = 'kit-dev-host:open-document'

/** A document handed to a new tab; `unsaved`: bytes the kit made, which no file holds yet (FA19). */
type Offered = { name: string; bytes: ArrayBuffer; mime?: string; unsaved?: boolean }
type Message = { want: string } | { token: string; document: Offered | null }

/**
 * Documents handed from this development host tab to new ones (`files/openDocument`): `offer`
 * keeps bytes under a fresh token until a tab opened with `?open-document=<token>` claims them
 * (`claim`), once. `channel` makes the channel (a test's).
 */
export class DocumentHandoff {
  private offered = new Map<string, Offered>()
  private channel: BroadcastChannel | null

  constructor(channel: () => BroadcastChannel | null = () => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null)) {
    this.channel = channel()
    this.channel?.addEventListener('message', (event: MessageEvent<Message>) => {
      const data = event.data
      if (!data || !('want' in data)) return
      const document = this.offered.get(data.want)
      if (!document) return
      this.offered.delete(data.want)
      this.channel!.postMessage({ token: data.want, document } satisfies Message)
    })
  }

  /** Keeps `document` for the tab that will claim it; answers the token for its address. */
  offer(document: Offered) {
    const token = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)
    this.offered.set(token, document)
    return token
  }

  /** The address of a new development host tab that opens the document under `token`. */
  static address(token: string, from: Location | URL = location) {
    const url = new URL(from.href)
    url.searchParams.set(OPEN_DOCUMENT_PARAM, token)
    return url.href
  }

  /** The document offered under `token` by another tab; null when none answers within `timeoutMs`. */
  claim(token: string, timeoutMs = 3000): Promise<Offered | null> {
    const channel = this.channel
    if (!channel) return Promise.resolve(null)
    return new Promise((resolve) => {
      const done = (document: Offered | null) => {
        clearTimeout(timer)
        channel.removeEventListener('message', listen)
        resolve(document)
      }
      const listen = (event: MessageEvent<Message>) => {
        const data = event.data
        if (data && 'token' in data && data.token === token) done(data.document)
      }
      const timer = setTimeout(() => done(null), timeoutMs)
      channel.addEventListener('message', listen)
      channel.postMessage({ want: token } satisfies Message)
    })
  }

  close() {
    this.channel?.close()
    this.channel = null
  }
}
