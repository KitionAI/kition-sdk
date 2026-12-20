// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { type Gateway, GatewayError } from '../src/page/gateway'
import { t } from '../src/page/i18n'
import { mountReview, renderComparison, shown, type Comparison } from '../src/page/review'

const base: Comparison = { path: 'a.ktable', kit: 'kit.table', state: 'ready', stale: false, diff: null, summary: { base: 'one row', draft: 'two rows' }, previews: { base: 'iVBOR', draft: 'iVBOR' } }

describe('the gateway page: the draft review', () => {
  it('shows each change: created, changed field by field before and after, moved, deleted, texts, and what was left out', () => {
    const view = renderComparison({
      ...base,
      diff: {
        created: [{ id: 'row:3', type: 'Row', values: { title: 'New' } }],
        changed: [{ id: 'cell:A1', type: 'Cell', edits: [{ field: 'value', before: 'Plan', after: 'Plan B' }, { field: 'note', before: { excerpt: 'long…', length: 900 }, after: 2 }] }],
        moved: [{ id: 'row:2', type: 'Row', from: { index: 1 }, to: { index: 0 } }],
        deleted: [{ id: 'row:9', type: 'Row' }],
        texts: [{ id: 'cell:A1', field: 'value', before: 'Plan', after: 'Plan B' }],
        truncated: { created: 3, edits: 0 },
      },
    })
    expect(view.querySelector('[data-testid="draft-counts"]')?.textContent).toContain('1 created')
    const edits = [...view.querySelectorAll('[data-testid="edit"]')].map((edit) => edit.textContent)
    expect(edits).toEqual(['value Plan → Plan B', 'note long… → 2'])
    expect(view.querySelector('[data-change="moved"]')?.textContent).toContain('{"index":1} → {"index":0}')
    expect(view.querySelector('[data-change="deleted"]')?.textContent).toContain('Row row:9')
    expect(view.querySelector('[data-testid="draft-truncated"]')?.textContent).toContain('3 created')
    expect(view.querySelectorAll('img')).toHaveLength(2)
    expect(view.querySelector('[data-testid="draft-before"]')?.textContent).toContain('one row')
  })

  it('says why a kit without an object model is compared by its pictures', () => {
    const view = renderComparison({ ...base, previews: {}, diffUnavailable: 'a copy of the file has no KDM state history to compare' })
    expect(view.querySelector('[data-testid="draft-no-model"]')?.textContent).toContain('no KDM state history')
    expect(view.querySelectorAll('img')).toHaveLength(0)
    expect(shown(undefined)).toBe('—')
  })
})

describe('the gateway page: merging a draft (document-data D18)', () => {
  /** A review over a gateway whose compare answers `compared` in turn and whose merge answers `merging`. */
  const reviewing = (compared: boolean[], merging: () => unknown) => {
    const gateway = {
      json: async () => ({ ...base, stale: compared.shift() ?? false }),
      send: async (path: string) => {
        if (path !== 'api/v1/kits/drafts/merge') throw new Error(path)
        return merging()
      },
    } as unknown as Gateway
    const container = document.createElement('div')
    document.body.replaceChildren(container)
    const onDone = vi.fn()
    mountReview(gateway, 'a.ktable', container, { onDone })
    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
    return { container, onDone, button }
  }

  it('says the file was merged and the draft kept, with the warnings, when the comments were not kept', async () => {
    const { container, onDone, button } = reviewing([false, false], () => ({ path: 'a.ktable', merged: true, sha256: 'b'.repeat(64), warnings: ['the comments could not be kept'], draftKept: true }))
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('merged'))
    expect(document.querySelector('[data-testid="toast-success"]')).toBeNull()
    const kept = document.querySelector('[data-testid="toast-warning"]')
    expect(kept?.textContent).toContain(t('mergedDraftKept'))
    expect(kept?.textContent).toContain('the comments could not be kept')
    // The draft is still there: the review offers merging again and discarding it.
    expect(container.querySelector('[data-testid="draft-kept"]')?.textContent).toContain('the comments could not be kept')
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    expect(button('draft-discard').disabled).toBe(false)
  })

  it('says the comments changed when a merge is refused as stale while the file did not', async () => {
    const { button } = reviewing([false, false], () => {
      throw new GatewayError('the comments of `a.ktable` changed since the draft forked from it', 409, 'stale', { reason: 'stale' })
    })
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(button('draft-overwrite').hidden).toBe(false))
    const stale = document.querySelector<HTMLElement>('[data-testid="draft-stale"]')!
    expect(stale.hidden).toBe(false)
    expect(stale.textContent).toBe(t('staleComments'))
    expect(button('draft-merge').hidden).toBe(true)
  })

  it('still says the file changed when a merge is refused as stale because it did', async () => {
    const { button } = reviewing([false, true], () => {
      throw new GatewayError('`a.ktable` changed since the draft forked from it', 409, 'stale', { reason: 'stale' })
    })
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(button('draft-overwrite').hidden).toBe(false))
    expect(document.querySelector('[data-testid="draft-stale"]')?.textContent).toBe(t('stale'))
  })
})
