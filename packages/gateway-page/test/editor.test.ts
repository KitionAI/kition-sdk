// @vitest-environment jsdom
/**
 * The editor view with the review and the document data, as the page runs them (`editor.ts`): a
 * merge that kept its draft leaves the review open and takes the merged file; a document-data
 * conflict the kit's editor does not tell is told by the page, with a reload, and only then.
 */
import { DATA_CONFLICT_CAPABILITY } from '@kition/kit-ui-protocol'
import { describe, expect, it, vi } from 'vitest'
import type { Bridge } from '../src/page/bridge'
import { EditorView } from '../src/page/editor'
import type { Gateway } from '../src/page/gateway'
import { t } from '../src/page/i18n'

const posted = vi.hoisted(() => [] as Array<{ type?: string }>)
vi.mock('../src/page/parent', () => ({ post: (message: { type?: string }) => void posted.push(message), framed: () => true, listen: () => undefined }))

const comparison = { path: 'a.ktable', kit: 'kit.table', state: 'ready', stale: false, diff: null, summary: {}, previews: {} }

function view(gateway: Partial<Gateway>) {
  const root = document.createElement('div')
  root.append(Object.assign(document.createElement('div'), { className: 'banner', hidden: true }), Object.assign(document.createElement('main'), { className: 'stage' }))
  document.body.replaceChildren(root)
  const bridge = { listeners: new Set<(method: string, params: Record<string, unknown>) => void>() }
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
