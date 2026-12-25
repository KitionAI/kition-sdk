// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS } from './editor'
import { useResourceNotices } from './resourceNotices'

const words = KIT_UI_CATALOGS['en-US'] as Record<string, string>

/** A document whose engine tells what is asked of it. */
function engine() {
  const listeners = new Set<() => void>()
  const doc = { held: { waiting: 0, refused: 0 }, missing: [] as { path: string; why: string }[], onResources: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)) }
  const tell = (more: Partial<typeof doc>) => act(() => (Object.assign(doc, more), listeners.forEach((listener) => listener())))
  return { doc, tell }
}

function Editor({ doc }: { doc: ReturnType<typeof engine>['doc'] }) {
  useResourceNotices(doc, (key) => words[key])
  return <Toaster />
}

let root: Root
const render = (editor: React.ReactElement) => act(() => root.render(editor))
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => toast.dismiss())
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})
const later = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const shown = (key: string) => document.body.textContent!.includes(words[key])

it('says what is waited for once it takes a while, and nothing once it came', () => {
  const { doc, tell } = engine()
  render(<Editor doc={doc} />)
  tell({ held: { waiting: 1, refused: 0 } })
  expect(shown('resourcesComing')).toBe(false)
  later(500)
  expect(shown('resourcesComing')).toBe(true)
  tell({ held: { waiting: 0, refused: 0 } })
  expect(shown('resourcesComing')).toBe(false)
})

it('says that nothing was done when they did not come, also after a wait it told of', () => {
  const { doc, tell } = engine()
  render(<Editor doc={doc} />)
  tell({ held: { waiting: 1, refused: 0 }, missing: [{ path: 'fonts/a/A.ttf', why: 'offline' }] })
  later(500)
  tell({ held: { waiting: 1, refused: 1 } })
  tell({ held: { waiting: 0, refused: 1 } })
  expect([shown('resourcesRefused'), shown('resourcesComing'), shown('resourcesLacking')]).toEqual([true, false, false])
})

it('says once that a document is shown with similar fonts, and again when it is so anew', () => {
  const { doc, tell } = engine()
  const missing = [{ path: 'fonts/a/A.ttf', why: 'offline' }]
  Object.assign(doc, { missing })
  render(<Editor doc={doc} />)
  expect(shown('resourcesLacking')).toBe(true)
  act(() => toast.dismiss())
  tell({ missing: [...missing] })
  expect(shown('resourcesLacking')).toBe(false)
  tell({ missing: [] })
  tell({ missing })
  expect(shown('resourcesLacking')).toBe(true)
})
