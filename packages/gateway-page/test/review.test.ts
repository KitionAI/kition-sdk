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
  /**
   * A review over a gateway whose compare answers `compared` in turn (a comparison, or an error to
   * throw) and whose merge answers `merging`. Its host closes it on `onDone`, as the editor does.
   */
  const reviewing = (compared: Array<boolean | Partial<Comparison> | Error>, merging: (body: unknown) => unknown, discarding: () => unknown = () => null) => {
    const merges: unknown[] = []
    const gateway = {
      json: async () => {
        const next = compared.shift() ?? false
        if (next instanceof Error) throw next
        return typeof next === 'boolean' ? { ...base, stale: next } : { ...base, ...next }
      },
      send: async (path: string, body: unknown) => {
        if (path === 'api/v1/kits/drafts/discard') return discarding()
        if (path !== 'api/v1/kits/drafts/merge') throw new Error(path)
        merges.push(body)
        return merging(body)
      },
    } as unknown as Gateway
    const container = document.createElement('div')
    document.body.replaceChildren(container)
    const onKept = vi.fn()
    const onDone = vi.fn(() => {
      review.close()
      container.replaceChildren()
    })
    const review = mountReview(gateway, 'a.ktable', container, { onDone, onKept })
    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
    return { container, onDone, onKept, button, merges }
  }

  it('says the file was merged and the draft kept, with the warnings, when the comments were not kept', async () => {
    const { container, onDone, onKept, button } = reviewing([false, false], () => ({ path: 'a.ktable', merged: true, sha256: 'b'.repeat(64), warnings: ['the comments could not be kept'], draftKept: true }))
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(onKept).toHaveBeenCalledTimes(1))
    // The review stays open on the kept draft: its host only takes the merged file.
    expect(onDone).not.toHaveBeenCalled()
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

describe('the gateway page: a review that cannot compare or was refused (document-data D18)', () => {
  const reviewing = (compared: Array<Partial<Comparison> | Error>, merging: (body: unknown) => unknown) => {
    const merges: unknown[] = []
    const sent: string[] = []
    const gateway = {
      json: async () => {
        const next = compared.shift() ?? {}
        if (next instanceof Error) throw next
        return { ...base, ...next }
      },
      send: async (path: string, body: unknown) => {
        sent.push(path)
        if (path === 'api/v1/kits/drafts/discard') return null
        merges.push(body)
        return merging(body)
      },
    } as unknown as Gateway
    const container = document.createElement('div')
    document.body.replaceChildren(container)
    const onDone = vi.fn()
    mountReview(gateway, 'a.ktable', container, { onDone })
    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
    return { container, onDone, button, merges, sent }
  }

  it('discards a draft whose comparison does not read, and merges nothing', async () => {
    const { container, button, onDone, sent } = reviewing([new GatewayError('the draft snapshot does not read', 500, 'unreadable', null)], () => null)
    await vi.waitFor(() => expect(container.querySelector('[data-testid="draft-compare-failed"]')).not.toBeNull())
    expect(button('draft-merge').disabled).toBe(true)
    expect(button('draft-discard').disabled).toBe(false)
    button('draft-discard').click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('discarded'))
    expect(sent).toEqual(['api/v1/kits/drafts/discard'])
  })

  it('offers no overwrite when the comparison after a stale refusal does not read', async () => {
    for (const failure of [new GatewayError('no draft', 404, 'not-found', null), new GatewayError('does not read', 500, 'unreadable', null)]) {
      const { button } = reviewing([{}, failure], () => {
        throw new GatewayError('`a.ktable` changed since the draft forked from it', 409, 'stale', { reason: 'stale' })
      })
      await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
      button('draft-merge').click()
      await vi.waitFor(() => expect(document.querySelector('[data-testid="draft-compare-failed"], [data-testid="draft-none"]')).not.toBeNull())
      expect(button('draft-overwrite').hidden || button('draft-overwrite').disabled).toBe(true)
      expect(button('draft-merge').disabled).toBe(true)
      expect(button('draft-discard').disabled).toBe(failure.status === 404)
    }
  })

  it('says the comments changed when the comparison says so, and names the versions it compared with the overwrite', async () => {
    const versions = { file: 'f'.repeat(64), data: '42' }
    const { button, merges } = reviewing([{}, { stale: true, changed: ['data'], versions }], (body) => {
      if ((body as { overwrite?: boolean }).overwrite) return { path: 'a.ktable', merged: true, sha256: 'b'.repeat(64) }
      throw new GatewayError('the comments of `a.ktable` changed since the draft forked from it', 409, 'stale', { reason: 'stale' })
    })
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(button('draft-overwrite').hidden).toBe(false))
    expect(document.querySelector('[data-testid="draft-stale"]')?.textContent).toBe(t('staleComments'))
    button('draft-overwrite').click()
    await vi.waitFor(() => expect(merges).toHaveLength(2))
    expect(merges[1]).toEqual({ path: 'a.ktable', overwrite: true, versions })
  })
})

describe('the gateway page: the review follows the gateway’s draft answers', () => {
  const reviewing = (compared: Array<Partial<Comparison>>, merging: (body: unknown) => unknown, discarding: () => unknown = () => ({ path: 'a.ktable', discarded: true })) => {
    const merges: unknown[] = []
    const gateway = {
      json: async () => ({ ...base, ...(compared.length > 1 ? compared.shift() : compared[0]) }),
      send: async (path: string, body: unknown) => {
        if (path === 'api/v1/kits/drafts/discard') return discarding()
        merges.push(body)
        return merging(body)
      },
    } as unknown as Gateway
    const container = document.createElement('div')
    document.body.replaceChildren(container)
    const onDone = vi.fn()
    const onKept = vi.fn()
    mountReview(gateway, 'a.ktable', container, { onDone, onKept })
    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
    return { container, onDone, onKept, button, merges }
  }
  const staleRefusal = (changed: string[]) => new GatewayError('changed since the draft forked', 409, 'stale', { reason: 'stale', changed, versions: { file: 'x', data: 'y' } })

  it('names the versions it compared with every overwrite, and compares again when the overwrite is refused', async () => {
    const first = { file: 'a'.repeat(64), data: '41' }
    const second = { file: 'a'.repeat(64), data: '42' }
    let refusals = 2
    const { button, merges, onDone } = reviewing(
      [{ stale: true, changed: ['data'], versions: first }, { stale: true, changed: ['data'], versions: second }],
      () => {
        if (refusals > 0) {
          refusals -= 1
          throw staleRefusal(['data'])
        }
        return { path: 'a.ktable', merged: true, sha256: 'b'.repeat(64) }
      },
    )
    await vi.waitFor(() => expect(button('draft-overwrite').hidden).toBe(false))
    expect(document.querySelector('[data-testid="draft-stale"]')?.textContent).toBe(t('staleComments'))
    await vi.waitFor(() => expect(button('draft-overwrite').disabled).toBe(false))
    button('draft-overwrite').click()
    // Refused again (the comments moved after the comparison): compared again, offered again.
    await vi.waitFor(() => expect(merges).toHaveLength(1))
    await vi.waitFor(() => expect(button('draft-overwrite').disabled).toBe(false))
    expect(button('draft-overwrite').hidden).toBe(false)
    button('draft-overwrite').click()
    await vi.waitFor(() => expect(merges).toHaveLength(2))
    await vi.waitFor(() => expect(button('draft-overwrite').disabled).toBe(false))
    button('draft-overwrite').click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('merged'))
    expect(merges).toEqual([
      { path: 'a.ktable', overwrite: true, versions: first },
      { path: 'a.ktable', overwrite: true, versions: second },
      { path: 'a.ktable', overwrite: true, versions: second },
    ])
  })

  it('says both changed when the file and its comments did', async () => {
    const { button } = reviewing([{ stale: true, changed: ['file', 'data'], versions: { file: null, data: null } }], () => null)
    await vi.waitFor(() => expect(button('draft-overwrite').hidden).toBe(false))
    expect(document.querySelector('[data-testid="draft-stale"]')?.textContent).toBe(t('staleBoth'))
  })

  it('after a merge that kept its draft, shows its warnings, offers no overwrite, and merges again over what it compared', async () => {
    const versions = { file: 'c'.repeat(64), data: 'none' }
    const kept = { path: 'a.ktable', merged: true, sha256: 'c'.repeat(64), draftKept: true, warnings: ['the document data of a.ktable was not read when the draft forked'] }
    // Before the merge nothing changed; after it the file is the merged one, which the gateway calls stale.
    const { button, merges, onDone, onKept } = reviewing([{ stale: false, changed: [], versions: { file: 'a'.repeat(64), data: 'none' } }, { stale: true, changed: ['file'], versions }], () => kept)
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(onKept).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    expect(document.querySelector('[data-testid="draft-kept"]')?.textContent).toContain('was not read when the draft forked')
    expect(button('draft-overwrite').hidden).toBe(true)
    expect(button('draft-merge').hidden).toBe(false)
    expect((document.querySelector('[data-testid="draft-stale"]') as HTMLElement).hidden).toBe(true)
    expect(button('draft-discard').disabled).toBe(false)
    button('draft-merge').click()
    await vi.waitFor(() => expect(merges).toHaveLength(2))
    expect(merges[1]).toEqual({ path: 'a.ktable', overwrite: true, versions })
    expect(onDone).not.toHaveBeenCalled()
  })

  it('says a document open with unsaved work keeps the draft from merging, and offers no overwrite', async () => {
    const { button, onDone } = reviewing([{ stale: false, changed: [] }], () => {
      throw new GatewayError('`a.ktable` is open with work that is not saved or kept yet: save or close it, then merge the draft', 409, 'unsaved', { reason: 'unsaved' })
    })
    await vi.waitFor(() => expect(button('draft-merge').disabled).toBe(false))
    button('draft-merge').click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="draft-unsaved"]')?.textContent).toContain(t('mergeUnsaved')))
    expect(button('draft-overwrite').hidden).toBe(true)
    expect(button('draft-merge').disabled).toBe(false)
    expect(button('draft-discard').disabled).toBe(false)
    expect(onDone).not.toHaveBeenCalled()
  })

  it('keeps the review on a draft the gateway could not discard, with its warnings', async () => {
    const { button, onDone } = reviewing([{ stale: false, changed: [] }], () => null, () => ({ path: 'a.ktable', discarded: false, warnings: ['the draft of a.ktable could not be removed: busy'] }))
    await vi.waitFor(() => expect(button('draft-discard').disabled).toBe(false))
    button('draft-discard').click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="draft-discard-kept"]')?.textContent).toContain('could not be removed: busy'))
    expect(document.querySelector('[data-testid="toast-info"]')).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    expect(button('draft-discard').disabled).toBe(false)
    expect(button('draft-merge').disabled).toBe(false)
  })
})
