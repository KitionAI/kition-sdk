import { describe, expect, it, vi } from 'vitest'
import { createLinkReporter, LINKS_REPORT_MS } from './links'

function host(capabilities: string[]) {
  const sent: unknown[] = []
  return { sent, host: { init: { capabilities }, peer: { notify: (method: string, params: unknown) => sent.push([method, params]) } } as never }
}

const media = (path: string) => ({ id: `item:${path}`, kind: 'media' as const, target: { path } })

describe('the document reports its links (links/changed, LK4)', () => {
  it('sends checked links when they change, at most about once a second', () => {
    vi.useFakeTimers()
    let clock = 0
    const { host: h, sent } = host(['links'])
    const reporter = createLinkReporter(h, () => clock)
    expect(reporter.available).toBe(true)
    reporter.report([media('a.mov'), { id: 'x', kind: 'media', target: { path: '/abs.mov' } }])
    expect(sent).toEqual([['links/changed', { links: [media('a.mov')] }]])
    reporter.report([media('a.mov')])
    clock = 10
    reporter.report([media('a.mov'), media('b.mov')])
    expect(sent).toHaveLength(1)
    clock = LINKS_REPORT_MS
    vi.advanceTimersByTime(LINKS_REPORT_MS)
    expect(sent).toEqual([['links/changed', { links: [media('a.mov')] }], ['links/changed', { links: [media('a.mov'), media('b.mov')] }]])
    clock = 5 * LINKS_REPORT_MS
    reporter.report([media('a.mov'), media('b.mov')])
    expect(sent).toHaveLength(2)
    reporter.close()
    vi.useRealTimers()
  })

  it('sends nothing where the host does not take links', () => {
    const { host: h, sent } = host([])
    const reporter = createLinkReporter(h)
    reporter.report([media('a.mov')])
    expect(reporter.available).toBe(false)
    expect(sent).toEqual([])
  })
})
