// @vitest-environment jsdom
/**
 * The editor view with the review and the document data, as the page runs them (`editor.ts`): a
 * merge that kept its draft leaves the review open and takes the merged file; a document-data
 * conflict the kit's editor does not tell is told by the page, with a reload, and only then.
 */
import { DATA_CONFLICT_CAPABILITY } from '@kition/kit-ui-protocol'
import { describe, expect, it, vi } from 'vitest'
import type { GatewayPageKey } from '../src/index'
import type { Bridge } from '../src/page/bridge'
import { EditorView } from '../src/page/editor'
import type { Gateway } from '../src/page/gateway'
import { t } from '../src/page/i18n'

const posted = vi.hoisted(() => [] as Array<{ type?: string }>)
vi.mock('../src/page/parent', () => ({ post: (message: { type?: string }) => void posted.push(message), framed: () => true, listen: () => undefined }))

/** The handlers the page gives the kit it mounts. */
const mounted = vi.hoisted(() => ({ handlers: null as null | { shortcut: (key: object) => void } }))
vi.mock('@kition/kit-host', async (original) => ({
  ...(await original<typeof import('@kition/kit-host')>()),
  mountKit: async (_frame: HTMLIFrameElement, options: { handlers: { shortcut: (key: object) => void } }) => {
    mounted.handlers = options.handlers
    return { capabilities: [], focus: () => undefined, close: () => undefined }
  },
}))

const comparison = { path: 'a.ktable', kit: 'kit.table', state: 'ready', stale: false, diff: null, summary: {}, previews: {} }

function view(gateway: Partial<Gateway>) {
  const root = document.createElement('div')
  root.append(Object.assign(document.createElement('div'), { className: 'banner', hidden: true }), Object.assign(document.createElement('main'), { className: 'stage' }))
  document.body.replaceChildren(root)
  const bridge = { listeners: new Set<(method: string, params: Record<string, unknown>) => void>(), register: () => () => undefined }
  return { editor: new EditorView(gateway as Gateway, bridge as unknown as Bridge, 'a.ktable', root, false), root, bridge }
}

describe('the editor view: a merge that kept its draft (document-data D18)', () => {
  it('leaves the review open, takes the merged file, and keeps discard and merge usable', async () => {
    const heads: string[] = []
    posted.length = 0
    const { editor, bridge } = view({
      json: (async () => comparison) as never,
      send: (async (path: string) => {
        if (path !== 'api/v1/kits/drafts/merge') throw new Error(path)
        return { path: 'a.ktable', merged: true, sha256: 'b'.repeat(64), warnings: ['the comments could not be kept'], draftKept: true }
      }) as never,
      fetch: (async (path: string, init: RequestInit = {}) => {
        heads.push(`${init.method ?? 'GET'} ${path}`)
        return new Response(null, { status: 200, headers: { etag: '"merged"' } })
      }) as never,
    })
    const notices: string[] = []
    bridge.listeners.add((method) => void notices.push(method))
    try {
      editor.review()
      const button = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
      await vi.waitFor(() => expect(button('draft-merge')?.disabled).toBe(false))
      button('draft-merge')!.click()
      await vi.waitFor(() => expect(heads).toContain('HEAD kit-files/a.ktable'))
      // Still open on the kept draft, compared again: merge and discard stay usable.
      await vi.waitFor(() => expect(button('draft-merge')?.disabled).toBe(false))
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      expect(button('draft-discard')?.disabled).toBe(false)
      expect(document.querySelector('[data-testid="draft-kept"]')?.textContent).toContain('the comments could not be kept')
      expect(notices).toContain('kit/draftsChanged')
      // The host that frames the page is not told the review ended.
      expect(posted.filter((message) => message.type === 'reviewed')).toEqual([])
    } finally {
      editor.close()
    }
  })
})

describe('the editor view: a document-data conflict the kit does not tell (document-data D7)', () => {
  const conflict = (capabilities: string[]) => {
    const { editor, root } = view({})
    ;(editor as unknown as { connection: { capabilities: string[] } }).connection = { capabilities }
    ;(editor as unknown as { dataConflict: () => void }).dataConflict()
    return { editor, root }
  }

  it('tells the person and offers a reload for a kit without the capability, once', () => {
    const { editor, root } = conflict(['kdm-state'])
    ;(editor as unknown as { dataConflict: () => void }).dataConflict()
    const notices = root.querySelectorAll('[data-testid="data-conflict"]')
    expect(notices).toHaveLength(1)
    expect(notices[0]!.textContent).toContain(t('dataConflict'))
    expect(root.querySelector('[data-testid="data-conflict-reload"]')).not.toBeNull()
    // Closing the editor (a reload reopens it) takes the notice away.
    editor.close()
    expect(root.querySelector('[data-testid="data-conflict"]')).toBeNull()
  })

  it('shows nothing of its own for a kit whose editor tells it', () => {
    const { root } = conflict(['kdm-state', DATA_CONFLICT_CAPABILITY])
    expect(root.querySelector('[data-testid="data-conflict"]')).toBeNull()
  })
})

describe('the editor view: the key that closes the file (issue-close-key-by-letter)', () => {
  /** What the page posts when the kit leaves `key` to its host. */
  const press = async (key: GatewayPageKey) => {
    const { editor } = view({
      root: new URL('http://127.0.0.1:1/'),
      url: (path: string) => new URL(path, 'http://127.0.0.1:1/').href,
      fetch: (async () => new Response(null, { status: 404 })) as never,
      json: (async () => ({ drafts: [] })) as never,
    } as never)
    Object.assign(editor, { kit: { id: 'kit.note', name: 'Note' }, direct: false })
    mounted.handlers = null
    await (editor as unknown as { mount: (editor: { base: string }, file: { bytes: ArrayBuffer; stamp: string }) => Promise<void> }).mount({ base: 'kits/kit.note/web/' }, { bytes: new ArrayBuffer(0), stamp: '1-1' })
    posted.length = 0
    mounted.handlers!.shortcut({ meta: false, ctrl: false, shift: false, alt: false, ...key })
    editor.close()
    return posted.map((message) => message.type)
  }

  // docs/sdk/gateway-page.md: the key as any host shortcut, then the request to close.
  it('is the W a French keyboard types, where a US one has Z, and sends the same', async () => {
    const french = await press({ key: 'w', code: 'KeyZ', meta: true })
    expect(french).toEqual(['shortcut', 'request-close'])
    expect(french).toEqual(await press({ key: 'w', code: 'KeyW', meta: true }))
  })

  it('is not the Z a French keyboard types where a US one has W', async () => {
    expect(await press({ key: 'z', code: 'KeyW', meta: true })).toEqual(['shortcut'])
  })

  it('is Cmd+W of a US keyboard and of one without Latin letters', async () => {
    expect(await press({ key: 'w', code: 'KeyW', meta: true })).toEqual(['shortcut', 'request-close'])
    expect(await press({ key: '\u0446', code: 'KeyW', ctrl: true })).toEqual(['shortcut', 'request-close'])
    expect(await press({ key: 'w', code: 'KeyW' })).toEqual(['shortcut'])
  })

  it('is no W with a second modifier key, on a French keyboard or a US one', async () => {
    for (const code of ['KeyZ', 'KeyW']) {
      expect(await press({ key: 'W', code, shift: true, meta: true })).toEqual(['shortcut'])
      expect(await press({ key: 'w', code, alt: true, meta: true })).toEqual(['shortcut'])
      expect(await press({ key: 'w', code, ctrl: true, meta: true })).toEqual(['shortcut'])
    }
  })
})
