/**
 * The viewer example's page: attachments on the left, the one chosen open in `KitionViewer` in the
 * middle (read-only, no toolbar), and a chat on the right whose assistant runs on the server
 * (assistant.mjs) and reads the open document through the viewer's agent port, relayed to the
 * server (`relayAgentPort`, examples/embed-app/agent-relay.mjs).
 *
 * A file no listed kit opens is refused with `unsupported-file`, and the page offers a download.
 */
import { EmbedError, KitionEmbed, KitionViewer, kitForFile, relayAgentPort, type EmbedKitRoute, type EmbedViewer, type EmbedViewerStorage } from '@kition/sdk/embed'
import './style.css'

type Listed = { name: string; version: number; size: number }

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!
const fileUrl = (name: string, query = '') => `/api/files/${encodeURIComponent(name)}${query}`

async function ok(response: Response) {
  if (!response.ok) throw new Error(`${response.url}: ${response.status}`)
  return response
}

/** The page's files, read through its server; a viewer never writes. */
const storage: EmbedViewerStorage = {
  read: async (fileId) => {
    const response = await ok(await fetch(fileUrl(fileId)))
    return { bytes: new Uint8Array(await response.arrayBuffer()), version: `v${response.headers.get('x-file-version')}` }
  },
  stamp: async (fileId) => {
    const { version } = (await (await ok(await fetch(fileUrl(fileId, '?stamp')))).json()) as { version: number | null }
    return version === null ? null : `v${version}`
  },
}

const kits = (await (await ok(await fetch('/api/kits'))).json()) as EmbedKitRoute[]
const files = (await (await ok(await fetch('/api/files'))).json()) as Listed[]

let viewer: EmbedViewer | null = null
let relay: AbortController | null = null
let openName: string | null = null

/** Relays the viewer's agent port to the server, where the assistant reaches it (`/api/agent/<name>`). */
function relayTo(name: string, open: EmbedViewer) {
  relay?.abort()
  const controller = new AbortController()
  relay = controller
  const base = `/api/agent/${encodeURIComponent(name)}`
  const { signal } = controller
  void relayAgentPort(
    open.agentPort({ label: 'Assistant' }),
    {
      next: async () => {
        const response = await fetch(`${base}/next`, { signal })
        return response.status === 204 ? null : await response.json()
      },
      reply: async (message) => {
        await fetch(`${base}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message), signal })
      },
    },
    signal,
  ).catch(() => undefined)
}

const frame = $('viewer-frame')
const viewerPane = $('viewer')
const fallback = $('fallback')

let opening = 0
async function open(name: string) {
  const attempt = ++opening
  viewer?.destroy()
  viewer = null
  relay?.abort()
  relay = null
  openName = name
  frame.replaceChildren()
  fallback.hidden = true
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-file]')) button.setAttribute('aria-current', String(button.dataset.file === name))
  $('viewer-title').textContent = name
  $('viewer-kit').textContent = kitForFile(name, kits)?.id ?? ''
  viewerPane.dataset.file = name
  viewerPane.dataset.ready = 'false'
  delete viewerPane.dataset.error
  const protect = $<HTMLInputElement>('protect').checked
  try {
    const opened = await KitionViewer.mount(frame, {
      file: { id: name, name },
      kits,
      storage,
      identity: { user: () => ({ id: 'dev:reader', name: 'Reader' }) },
      ...(protect ? { display: { permissions: { download: false, export: false, share: false, copy: false }, watermark: { text: 'Confidential · Reader' } } } : {}),
    })
    if (attempt !== opening) return opened.destroy()
    viewer = opened
    relayTo(name, opened)
    await opened.ready()
    if (attempt === opening) viewerPane.dataset.ready = 'true'
  } catch (error) {
    if (attempt !== opening) return
    const code = error instanceof EmbedError ? error.code : 'failed'
    viewerPane.dataset.error = code
    frame.replaceChildren()
    fallback.hidden = false
    $('fallback-text').textContent = code === 'unsupported-file' ? `No viewer opens ${name}.${protect ? '' : ' Download it instead.'}` : `${name} could not be shown: ${error instanceof Error ? error.message : String(error)}`
    const download = $<HTMLAnchorElement>('download')
    download.hidden = protect
    if (protect) download.removeAttribute('href')
    else download.href = fileUrl(name)
    download.download = name
  }
}

const list = $('files')
for (const file of files) {
  const item = document.createElement('li')
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.file = file.name
  button.textContent = file.name
  button.title = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`
  button.addEventListener('click', () => void open(file.name))
  item.append(button)
  list.append(item)
}
$<HTMLInputElement>('protect').addEventListener('change', () => openName && void open(openName))

// --- The chat ---------------------------------------------------------------------------------------

const messages = $('messages')
function say(role: 'person' | 'assistant' | 'failed', text: string, tools?: Array<{ tool: string; error: string | null }>) {
  const item = document.createElement('li')
  item.className = role
  item.dataset.role = role
  item.textContent = text
  if (tools?.length) {
    const used = document.createElement('span')
    used.className = 'tools'
    used.textContent = `read with ${tools.map((tool) => (tool.error ? `${tool.tool} (${tool.error})` : tool.tool)).join(', ')}`
    item.append(used)
  }
  messages.append(item)
  item.scrollIntoView({ block: 'end' })
  return item
}

async function ask(question: string) {
  if (!openName || viewerPane.dataset.ready !== 'true') {
    say('failed', 'Open a file first: the assistant reads the open one.')
    return
  }
  say('person', question)
  const waiting = say('assistant', '…')
  try {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: openName, question }) })
    const answer = (await response.json()) as { answer?: string; error?: string; tools?: Array<{ tool: string; error: string | null }> }
    waiting.remove()
    if (!response.ok || !answer.answer) say('failed', answer.error ?? `the server answered ${response.status}`)
    else say('assistant', answer.answer, answer.tools)
  } catch (error) {
    waiting.remove()
    say('failed', error instanceof Error ? error.message : String(error))
  }
}

$<HTMLFormElement>('ask').addEventListener('submit', (event) => {
  event.preventDefault()
  const input = $<HTMLInputElement>('question')
  const question = input.value.trim()
  input.value = ''
  if (question) void ask(question)
})
for (const preset of document.querySelectorAll<HTMLButtonElement>('[data-question]')) preset.addEventListener('click', () => void ask(preset.dataset.question!))

const assistant = (await (await ok(await fetch('/api/chat'))).json()) as { by: string; mock: boolean }
const badge = $('assistant-badge')
badge.textContent = assistant.mock ? 'Mock AI' : assistant.by
badge.classList.toggle('model', !assistant.mock)
$('assistant-note').textContent = assistant.mock
  ? 'There is no model here: the answers come from fixed rules over what the viewer really reads from the open document. Connect your own model in your product (assistant.mjs).'
  : `Answers come from ${assistant.by}, which may only read the open document.`

// The end-to-end tests' hook: the same file in the same mode with the kit's full toolbar, to
// compare with the viewer (e2e/viewer.e2e.ts).
let control: { close: () => void } | null = null
;(window as unknown as { __VIEWER_TEST__: unknown }).__VIEWER_TEST__ = {
  async openWithToolbar(name: string) {
    control?.close()
    const element = document.createElement('div')
    element.dataset.testid = 'control'
    element.style.cssText = 'position:fixed;inset:0;z-index:10;background:#fff'
    document.body.append(element)
    const editor = await KitionEmbed.mount(element, {
      kits,
      file: { id: name, name },
      storage: { ...storage, write: async () => Promise.reject(new EmbedError('read-only', 'the example only reads')) },
      permissions: { mode: 'view' },
    })
    control = { close: () => (editor.destroy(), element.remove()) }
    await editor.ready()
  },
  closeControl() {
    control?.close()
    control = null
  },
}
document.body.dataset.loaded = 'true'
