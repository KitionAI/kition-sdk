// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SKINS } from '@kition/tessera/tokens'
import { PERSON_COLORS, type KitPeerPresence } from '@kition/kit-ui-protocol'
import { contrast, textOn } from './brand'
import { CARET_FLAG_MS, CollaborationMarks, SELECTION_TINT_OPACITY, type CollaborationLocate } from './CollaborationOverlay'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let surface: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  surface = document.createElement('div')
  document.body.append(surface)
  root = createRoot(surface)
})
afterEach(() => {
  act(() => root.unmount())
  surface.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const point = (offset: number) => ({ object: 'para', field: 'body', offset })
const peer = { principal: 'a', name: 'Alice', color: '#ce4054', selection: ['cell', 'gone'], caret: point(5), textRange: { anchor: point(9), focus: point(5) } }
const lease = { scope: 'cell', holder: { principalId: 'b', name: 'Bob', color: '#008395', self: false } }
const box = { x: 12, y: 22, width: 30, height: 14 }
const locate: CollaborationLocate = target => {
  if (typeof target === 'string') return target === 'cell' ? box : null
  if ('anchor' in target) return [{ ...box, width: 8 }, { ...box, y: 36, width: 4 }]
  return target.object === 'para' ? { ...box, x: target.offset, width: 0 } : null
}
const mark = (kind: string) => surface.querySelector<HTMLElement>(`[data-mark="${kind}"]`)!
const render = (peers: KitPeerPresence[] = [peer], at: CollaborationLocate = locate) =>
  act(() => root.render(<CollaborationMarks peers={peers} locate={at} leases={[lease, { ...lease, scope: 'mine', holder: { ...lease.holder, self: true } }]} />))
const bounds = (x: number, y: number, width: number, height: number) => ({ left: x, right: x + width, top: y, bottom: y + height } as DOMRect)
const move = (x: number, y: number) => act(() => surface.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true })))

it('paints both line fragments, the selected cell, caret and foreign lease in canvas coordinates', () => {
  render()
  const cell = mark('selection')
  expect([cell.style.left, cell.style.top, cell.style.width, cell.style.height]).toEqual(['12px', '22px', '30px', '14px'])
  expect(cell.style.border).toBe('2px solid rgb(206, 64, 84)')
  expect(mark('lease').style.border).toBe('2px dashed rgb(0, 131, 149)')
  expect([mark('caret').style.left, mark('caret').style.width, mark('caret').style.backgroundColor]).toEqual(['5px', '2px', 'rgb(206, 64, 84)'])
  expect(mark('caret').textContent).toBe('Alice')
  expect(mark('caret').firstElementChild).toHaveProperty('style.color', 'rgb(255, 255, 255)')
  const fragments = [...surface.querySelectorAll<HTMLElement>('[data-mark="range"]')]
  expect(fragments.map(n => [n.style.top, n.style.width, n.style.backgroundColor, n.style.opacity])).toEqual([
    ['22px', '8px', 'rgb(206, 64, 84)', '0.32'], ['36px', '4px', 'rgb(206, 64, 84)', '0.32'],
  ])
  expect(surface.querySelectorAll('[data-mark]')).toHaveLength(5)
  expect(surface.firstElementChild).toHaveProperty('style.pointerEvents', 'none')
})

it('shows the name again on hover or a move and the lease holder on hover without intercepting a click', () => {
  vi.useFakeTimers()
  render()
  act(() => vi.advanceTimersByTime(CARET_FLAG_MS))
  expect(surface.textContent).toBe('')
  vi.spyOn(mark('caret'), 'getBoundingClientRect').mockReturnValue(bounds(5, 22, 2, 14))
  vi.spyOn(mark('lease'), 'getBoundingClientRect').mockReturnValue(bounds(12, 22, 30, 14))
  move(5, 24)
  expect(surface.textContent).toBe('Alice')
  move(20, 25)
  expect(surface.textContent).toBe('Bob is editing')
  expect(mark('lease').firstElementChild).toHaveProperty('style.color', 'rgb(0, 0, 0)')
  move(90, 25)
  expect(surface.textContent).toBe('')
  render([{ ...peer, caret: point(6) }])
  expect(mark('caret').style.left).toBe('6px')
  expect(surface.textContent).toBe('Alice')
  act(() => vi.advanceTimersByTime(CARET_FLAG_MS))
  expect(surface.textContent).toBe('')
})

it('coalesces scroll and zoom layout, sharing one location per distinct target across 20 peers', () => {
  let zoom = 1
  const at = vi.fn<CollaborationLocate>(() => ({ ...box, x: box.x * zoom - surface.scrollLeft }))
  const peers = Array.from({ length: 20 }, (_, i) => ({ ...peer, principal: String(i), selection: ['cell'] }))
  render(peers, at)
  expect(at).toHaveBeenCalledTimes(3)
  expect(mark('caret').style.left).toBe('12px')
  let refresh!: FrameRequestCallback
  const raf = vi.fn((callback: FrameRequestCallback) => { refresh = callback; return 1 })
  vi.stubGlobal('requestAnimationFrame', raf)
  surface.scrollLeft = 3
  surface.dispatchEvent(new Event('scroll'))
  zoom = 2
  surface.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true }))
  expect(raf).toHaveBeenCalledTimes(1)
  act(() => refresh(0))
  expect(mark('caret').style.left).toBe('21px')
  expect(at).toHaveBeenCalledTimes(6)
})

it('drops invisible targets and collapsed ranges, with no layer or geometry work when alone', () => {
  const at = vi.fn<CollaborationLocate>(() => null)
  render([{ ...peer, textRange: { anchor: point(5), focus: point(5) } }], at)
  expect(surface.querySelectorAll('[data-mark]')).toHaveLength(0)
  expect(at.mock.calls.map(([target]) => target)).toEqual(['cell', 'gone', point(5)])
  at.mockClear()
  const listener = vi.spyOn(window, 'addEventListener')
  act(() => root.render(<CollaborationMarks peers={[]} leases={[]} locate={at} />))
  expect(surface.childElementCount).toBe(0)
  expect(at).not.toHaveBeenCalled()
  expect(listener).not.toHaveBeenCalled()
})

it('keeps all 20 colors and their tinted text readable on the actual light and dark theme tokens', () => {
  expect(new Set(PERSON_COLORS).size).toBe(20)
  for (const color of PERSON_COLORS) {
    expect(contrast(color, textOn(color))).toBeGreaterThanOrEqual(4.5)
    for (const { tokens } of Object.values(SKINS)) {
      for (const token of ['--kit-surface', '--kit-surface-muted', '--kit-canvas'] as const) {
        const bg = tokens[token]
        const channels = [1, 3, 5].map(i => {
          const channel = (hex: string) => parseInt(hex.slice(i, i + 2), 16)
          return Math.round(channel(color) * SELECTION_TINT_OPACITY + channel(bg) * (1 - SELECTION_TINT_OPACITY)).toString(16).padStart(2, '0')
        })
        const tint = '#' + channels.join('')
        expect(contrast(color, bg)).toBeGreaterThanOrEqual(3)
        expect(contrast(tint, bg)).toBeGreaterThanOrEqual(1.3)
        expect(contrast(tokens['--kit-text'], tint)).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})

it('outlines a shared history object once per author, keeping both colors visible', () => {
  const at = vi.fn(locate)
  const alice = { author: { principal: 'id27', name: 'Alice' }, objects: ['cell', 'cell', 'gone'] }
  const bob = { author: { principal: 'b', name: 'Bob', color: '#abc123' }, objects: ['cell'] }
  act(() => root.render(<CollaborationMarks peers={[]} leases={[]} authors={[alice, bob, alice]} locate={at} />))
  const marks = [...surface.querySelectorAll<HTMLElement>('[data-mark="history"]')]
  expect(marks.map(n => [n.style.outline, n.style.outlineOffset, n.style.left])).toEqual([
    ['2px solid #5c7c9b', '0', '12px'], ['2px solid #abc123', '2px', '12px'],
  ])
  expect(at.mock.calls.map(call => call[0])).toEqual(['cell','gone'])
})
