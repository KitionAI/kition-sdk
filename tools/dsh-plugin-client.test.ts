// The kition-kits DeepSeek Harness plugin's browser module, its pure parts: the turn projection
// (which kit files an agent's turn touched, and how, from the session's tool events) and the review
// card's state and actions. The rest runs in a real DeepSeek Harness (the plugin's test/web.e2e.ts).
import { describe, expect, it, vi } from 'vitest'

import { actionOf, cardActions, cardState, kitTurnDefinition, type KitTurnFile, type KitTurnState } from '../plugins/deepseek-harness/kition-kits/src/client/turn'

type Event = { type: string; data: Record<string, unknown> }

/** The projection of `events` as DeepSeek Harness's conversation engine runs it: start, then updates. */
function project(events: Event[]) {
  let state: KitTurnState | undefined
  for (const event of events) {
    const match = kitTurnDefinition.match(event)
    if (!match) continue
    state = match.role === 'start' ? kitTurnDefinition.start(undefined, { event }) : kitTurnDefinition.update({ state: state! }, { event })
  }
  return state!
}

const call = (callId: string, name: string, args: Record<string, unknown>): Event => ({ type: 'tool/call', data: { turn: 3, step: 1, callId, name, arguments: JSON.stringify(args) } })
const result = (callId: string, meta?: Record<string, unknown>, text = 'ok', isError = false): Event => ({
  type: 'tool/result',
  data: { turn: 3, step: 1, message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text }], isError }, ...(meta ? { meta } : {}) },
})

describe('the turn projection', () => {
  it('names a kit tool’s action, whatever its kit prefix', () => {
    expect(actionOf('mcp__kition__kit_run')).toBe('run')
    expect(actionOf('mcp__kition__kit_draft_ready')).toBe('draft_ready')
    expect(actionOf('mcp__kition__note_inspect')).toBe('inspect')
    expect(actionOf('bash')).toBeNull()
    expect(actionOf('mcp__other__kit_run')).toBeNull()
  })

  it('keeps each touched file with what each call did, from the result’s kept presentation', () => {
    const state = project([
      { type: 'turn/start', data: { turn: 3 } },
      call('a', 'mcp__kition__kit_inspect', { path: './notes/a.md' }),
      result('a', { kition: 1, path: 'notes/a.md', kit: 'kit.note', live: false, draft: false }),
      call('b', 'mcp__kition__kit_run', { path: 'notes/a.md', steps: [] }),
      result('b', { kition: 1, path: 'notes/a.md', kit: 'kit.note', live: true, draft: false }),
      call('c', 'mcp__kition__kit_run', { path: 't.ktable', draft: true, steps: [] }),
      result('c', { kition: 1, path: 't.ktable', kit: null, live: false, draft: true }),
      call('d', 'bash', { command: 'ls' }),
      call('e', 'mcp__kition__kit_run', { path: 'x.md', steps: [] }),
    ])
    expect(state.turn).toBe(3)
    expect(state.files.map((file) => [file.path, file.kit, file.operations.map((operation) => `${operation.action}:${operation.phase}:${operation.live ? 'live' : ''}${operation.draft ? 'draft' : ''}`)])).toEqual([
      ['notes/a.md', 'kit.note', ['inspect:done:', 'run:done:live']],
      ['t.ktable', null, ['run:done:draft']],
      ['x.md', null, ['run:pending:']],
    ])
  })

  it('reads a result without a kept presentation from its text, and a failed call as failed', () => {
    const state = project([
      { type: 'turn/start', data: { turn: 3 } },
      call('a', 'mcp__kition__kit_run', { path: 'a.md', steps: [] }),
      result('a', undefined, 'Ran 1 commands on `a.md` in its open Note editor\n{"live":true,"document":{"kit":"kit.note"}}'),
      call('b', 'mcp__kition__kit_run', { path: 'b.md', steps: [] }),
      result('b', undefined, 'refused', true),
      call('c', 'mcp__kition__kit_run', { path: 'c.md', steps: [] }),
      result('c', undefined, 'Ran 1 commands on your draft of `c.md`\n{"draft":{"state":"open","version":"v1"},"saved":false}'),
    ])
    expect(state.files[0]).toMatchObject({ path: 'a.md', kit: 'kit.note', operations: [{ phase: 'done', live: true }] })
    expect(state.files[1].operations[0].phase).toBe('failed')
    expect(state.files[2].operations[0]).toMatchObject({ phase: 'done', live: false, draft: true })
  })

  it('publishes the turn’s files at its Turn location, and nothing for a turn without kit files', () => {
    const empty = project([{ type: 'turn/start', data: { turn: 3 } }, call('d', 'bash', {})])
    expect(kitTurnDefinition.buildLocationData({ state: empty }, 'turn', null)).toBeNull()
    const state = project([{ type: 'turn/start', data: { turn: 3 } }, call('b', 'mcp__kition__kit_run', { path: 'a.md' })])
    const published = kitTurnDefinition.buildLocationData({ state }, 'turn', null)!
    expect(published).toEqual({ kind: 'turn', turn: 3, key: 'kitionTurn', value: { files: state.files } })
    expect(kitTurnDefinition.buildLocationData({ state }, 'turn', published)).toBe(published)
    expect(kitTurnDefinition.buildLocationData({ state }, 'step', null)).toBeNull()
  })
})

describe('a review card', () => {
  const file = (...operations: Array<Partial<KitTurnFile['operations'][number]>>): KitTurnFile => ({
    path: 'a.md',
    kit: 'kit.note',
    operations: operations.map((operation, at) => ({ callId: String(at), action: 'run', phase: 'done', writes: true, live: false, draft: false, created: false, ...operation })),
  })

  it('is there only for files the turn changed', () => {
    expect(cardState(file({ action: 'inspect', writes: false }), {})).toBeNull()
  })

  it('says how an edit was applied', () => {
    expect(cardState(file({ phase: 'pending' }), {})).toBe('pending')
    expect(cardState(file({ phase: 'failed' }), {})).toBe('failed')
    expect(cardState(file({ live: true }), {})).toBe('live')
    expect(cardState(file({}), {})).toBe('saved')
    expect(cardState(file({ created: true, action: 'create' }), {})).toBe('created')
    expect(cardState(file({}), { exists: false })).toBe('missing')
  })

  it('follows the draft the gateway lists', () => {
    const drafted = file({ draft: true })
    expect(cardState(drafted, {})).toBe('draft-open')
    expect(cardState(drafted, { draft: { state: 'open', stale: false } })).toBe('draft-open')
    expect(cardState(drafted, { draft: { state: 'ready', stale: false } })).toBe('draft-ready')
    expect(cardState(drafted, { draft: { state: 'ready', stale: true } })).toBe('stale')
    expect(cardState(drafted, { draft: null })).toBe('draft-gone')
    expect(cardState(drafted, { draft: null, exists: false })).toBe('missing')
  })

  it('offers the person’s actions only where they apply: Merge and overwrite only for a stale draft', () => {
    expect(cardActions('draft-open')).toEqual(['open', 'review', 'merge', 'discard'])
    expect(cardActions('stale')).toEqual(['open', 'review', 'overwrite', 'discard'])
    expect(cardActions('live')).toEqual(['open'])
    expect(cardActions('missing')).toEqual([])
  })
})

describe('a turn’s drafts and the live window', async () => {
  const { draftedAt } = await import('../plugins/deepseek-harness/kition-kits/src/client/turn')
  const placement = await import('../plugins/deepseek-harness/kition-kits/src/client/placement')
  const { liveWindowRect } = placement
  const { hasLiveContent } = await import('../plugins/deepseek-harness/kition-kits/src/client/turn')

  it('knows when a turn drafted', () => {
    const op = (time: number, draft = true) => ({ callId: String(time), action: 'run', phase: 'done' as const, writes: true, live: false, draft, created: false, time })
    expect(draftedAt({ path: 'a.md', kit: null, operations: [op(10), op(30), op(50, false)] })).toBe(30)
    expect(draftedAt({ path: 'a.md', kit: null, operations: [op(10, false)] })).toBeNull()
  })

  it('places the live window small at the top right: beside the conversation where there is room, else over its right side; under the editor page’s narrow width, so the editor shows in Menus (no ribbon); nowhere (the sidebar) when the window is too small', () => {
    const { LIVE_WIDTH } = placement
    expect(LIVE_WIDTH).toBeLessThan(480)
    expect(liveWindowRect({ width: 1920, height: 1080 }, { right: 1300 })).toEqual({ x: 1464, y: 96, width: 440, height: 352 })
    // 1440 × 900, the composer's right edge at 1245: 163 px beside it, so the window lies over the column's right side.
    expect(liveWindowRect({ width: 1440, height: 900 }, { right: 1245 })).toEqual({ x: 984, y: 96, width: 440, height: 352 })
    expect(liveWindowRect({ width: 1500, height: 950 }, { right: 1293 })).toEqual({ x: 1044, y: 96, width: 440, height: 352 })
    expect(liveWindowRect({ width: 1600, height: 900 }, { right: 1220 })).toEqual({ x: 1236, y: 96, width: 348, height: 278 })
    expect(liveWindowRect({ width: 1920, height: 300 }, { right: 900 })).toBeNull()
    expect(liveWindowRect({ width: 340, height: 900 }, null)).toBeNull()
  })

  it('opens the live window once the turn wrote something into the file, not when it only created it', () => {
    const op = (action: string, phase: 'pending' | 'done' | 'failed' = 'done') => ({ callId: action + phase, action, phase, writes: ['run', 'batch', 'create', 'draft_ready', 'draft_reopen'].includes(action), live: false, draft: false, created: action === 'create', time: 1 })
    const file = (...operations: ReturnType<typeof op>[]) => ({ path: 'deck.pptx', kit: 'kit.slide', operations })
    expect(hasLiveContent(file(op('create')))).toBe(false)
    expect(hasLiveContent(file(op('create'), op('inspect')))).toBe(false)
    expect(hasLiveContent(file(op('create'), op('run', 'failed')))).toBe(false)
    expect(hasLiveContent(file(op('create'), op('run', 'pending')))).toBe(true)
    expect(hasLiveContent(file(op('batch')))).toBe(true)
  })
})

describe('the person’s Merge and Discard on a card', async () => {
  const { comparedActions, discard, merge } = await import('../plugins/deepseek-harness/kition-kits/src/client/gateway')
  const seen = { stale: true, diff: null, version: 'v1', versions: { file: 'f1', data: 'none' } }

  it('name the draft that the card compared, and an overwrite the file and the comments as they were then', async () => {
    const sent: unknown[] = []
    vi.stubGlobal('document', { baseURI: 'http://localhost:1/' })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push([new URL(url).pathname, JSON.parse(String(init.body))])
      return new Response(JSON.stringify({ data: {} }))
    })
    try {
      await merge('k', 'a.md', seen)
      await merge('k', 'a.md', seen, true)
      await discard('k', 'a.md', 'v1')
    } finally {
      vi.unstubAllGlobals()
    }
    expect(sent).toEqual([
      ['/kition/w/k/api/v1/kits/drafts/merge', { path: 'a.md', overwrite: false, version: 'v1' }],
      ['/kition/w/k/api/v1/kits/drafts/merge', { path: 'a.md', overwrite: true, version: 'v1', versions: { file: 'f1', data: 'none' } }],
      ['/kition/w/k/api/v1/kits/drafts/discard', { path: 'a.md', version: 'v1' }],
    ])
  })

  it('wait for the comparison, and touch nothing that has no version', () => {
    const listed = { path: 'a.md', state: 'open', stale: true, version: 'v2' } as const
    const none = { merge: false, overwrite: false, comments: false, discard: null }
    expect(comparedActions(null, listed)).toEqual(none)
    expect(comparedActions('failed', listed)).toEqual({ ...none, discard: 'v2' })
    expect(comparedActions('failed', { ...listed, version: null })).toEqual(none)
    expect(comparedActions({ ...seen, version: null }, listed)).toEqual(none)
    expect(comparedActions({ ...seen, versions: { file: null, data: 'none' } }, listed)).toEqual({ ...none, discard: 'v1' })
    expect(comparedActions(seen, listed)).toEqual({ merge: true, overwrite: true, comments: false, discard: 'v1' })
  })

  it('leave a merge over changed comments to the review', () => {
    for (const changed of [['data'], ['file', 'data']] as const) {
      expect(comparedActions({ ...seen, changed: [...changed] })).toEqual({ merge: true, overwrite: false, comments: true, discard: 'v1' })
    }
    expect(comparedActions({ ...seen, changed: ['file'] })).toMatchObject({ overwrite: true, comments: false })
  })
})
