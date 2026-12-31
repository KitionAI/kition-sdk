/**
 * The editor page the service answers `GET /v1/open` with: `@kition/embed` mounting the kit for the
 * session's file, its storage provider the service's own `/v1/file` and `/v1/document-data`, with the
 * session as the bearer. Nothing in it is trusted by the service: every call is checked again.
 */
import type { Session } from './session'

export type PageOptions = { session: string; claims: Session; kitUrl: string; embedModule: string; nonce: string; title: string; toolbar?: 'full' | 'none' }

/** JSON safe inside `<script>`: no `<` that could close it. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

export function editorPage({ session, claims, kitUrl, embedModule, nonce, title, toolbar = 'full' }: PageOptions) {
  const { perms } = claims
  const config = {
    session,
    kit: { id: claims.kit, url: kitUrl },
    file: { id: claims.file, name: title },
    user: { id: claims.sub, name: claims.name || claims.sub },
    mode: perms.edit ? 'edit' : perms.comment ? 'comment' : 'view',
    display: { permissions: { download: perms.download, export: perms.export, share: perms.share }, watermark: claims.watermark },
    toolbar,
  }
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title>
<style nonce="${nonce}">html,body,#editor{margin:0;height:100%;overflow:hidden}</style></head>
<body><div id="editor"></div>
<script type="application/json" id="kition-config">${scriptJson(config)}</script>
<script type="module" nonce="${nonce}">
import { KitionEmbed, EmbedConflictError } from ${scriptJson(embedModule)}
const config = JSON.parse(document.getElementById('kition-config').textContent)
// The open token stays out of the page's address, history and referrers.
history.replaceState(null, '', location.pathname)
const auth = { authorization: 'Bearer ' + config.session }
async function failed(response) {
  const { error } = await response.json().catch(() => ({}))
  throw new Error(error ? 'the embed server answered ' + response.status + ': ' + error : 'the embed server answered ' + response.status)
}
// The document's data (the KDM state and the comments part) in one body: the KDM state's length
// (4 bytes, big-endian; 0: none), the KDM state (the snapshot's length, the snapshot, the blobs),
// then the comments part's JSON: \`null\` when there is none (a commit deletes the kept one), nothing
// when a commit leaves it out (the editor made no part: the integrator keeps the one it has).
const framed = (length, ...parts) => {
  const body = new Uint8Array(4 + parts.reduce((sum, part) => sum + part.length, 0))
  new DataView(body.buffer).setUint32(0, length)
  let at = 4
  for (const part of parts) {
    body.set(part, at)
    at += part.length
  }
  return body
}
const documentData = {
  read: async () => {
    const response = await fetch('/v1/document-data', { headers: auth })
    if (response.status === 404 || response.status === 501) return { version: null }
    if (!response.ok) return failed(response)
    const body = new Uint8Array(await response.arrayBuffer())
    const view = new DataView(body.buffer, body.byteOffset)
    const length = view.getUint32(0)
    const state = body.slice(4, 4 + length)
    const comments = body.slice(4 + length)
    const snapshotLength = length ? new DataView(state.buffer).getUint32(0) : 0
    return {
      version: response.headers.get('x-kition-data-version') || null,
      kdmState: length ? { snapshot: state.slice(4, 4 + snapshotLength).buffer, blobs: state.slice(4 + snapshotLength).buffer, fileStamp: response.headers.get('x-kition-file-stamp') ?? '' } : null,
      comments: comments.length ? JSON.parse(new TextDecoder().decode(comments)) : null,
    }
  },
  commit: async (fileId, parts, { fileVersion, expected }) => {
    // A comments part left out (\`undefined\`) is sent as nothing, so the kept one stays; \`null\` deletes it.
    const kdmState = parts.kdmState ? framed(parts.kdmState.snapshot.byteLength, new Uint8Array(parts.kdmState.snapshot), new Uint8Array(parts.kdmState.blobs)) : new Uint8Array()
    const comments = parts.comments === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(parts.comments))
    const guard = expected ? { 'if-match': expected } : { 'if-none-match': '*' }
    const response = await fetch('/v1/document-data', { method: 'PUT', headers: { ...auth, ...guard, 'x-kition-file-stamp': fileVersion }, body: framed(kdmState.length, kdmState, comments) })
    if (response.status === 409) throw new EmbedConflictError(fileId, response.headers.get('x-kition-data-version'))
    if (!response.ok) return failed(response)
    return await response.json()
  },
}
const storage = {
  read: async () => {
    const response = await fetch('/v1/file', { headers: auth })
    if (!response.ok) return failed(response)
    return { bytes: new Uint8Array(await response.arrayBuffer()), version: response.headers.get('x-kition-version') }
  },
  stamp: async () => {
    const response = await fetch('/v1/file/stamp', { headers: auth })
    if (!response.ok) return failed(response)
    return (await response.json()).version
  },
  write: async (fileId, bytes, { expectedVersion }) => {
    const response = await fetch('/v1/file', { method: 'PUT', headers: { ...auth, ...(expectedVersion ? { 'if-match': expectedVersion } : {}) }, body: bytes })
    if (response.status === 409) throw new EmbedConflictError(fileId, response.headers.get('x-kition-version'))
    if (!response.ok) return failed(response)
    return await response.json()
  },
  documentData,
}
const editor = await KitionEmbed.mount(document.getElementById('editor'), {
  kit: config.kit,
  file: config.file,
  storage,
  identity: { user: () => config.user },
  permissions: { mode: config.mode },
  display: config.display,
  ui: { toolbar: config.toolbar },
})
editor.on('saved', (saved) => parent.postMessage({ kitionDocument: 1, event: 'saved', version: saved.version }, '*'))
await editor.ready()
parent.postMessage({ kitionDocument: 1, event: 'ready' }, '*')
</script></body></html>`
}
