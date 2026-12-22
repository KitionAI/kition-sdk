// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MenuButton, MenuItem } from '@kition/tessera/ui'
import { TextSink } from './TextSink'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let host: HTMLDivElement | undefined
const render = (active = true) => {
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  act(() => root!.render(<TextSink active={active} onText={() => undefined} onKey={() => false} />))
  return host.querySelector('textarea')!
}
afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('TextSink embedded focus ownership', () => {
  it('does not focus on activation while the host owns keyboard focus', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus')
    render()
    expect(focus).not.toHaveBeenCalled()
  })

  it('focuses when the editor document is active, but respects another input', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const sink = render()
    expect(document.activeElement).toBe(sink)
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    render(false)
    render(true)
    expect(document.activeElement).toBe(input)
    input.remove()
  })

  it('does not reclaim focus when a deferred pointer action outlives iframe focus', () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    let pending: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { pending = callback; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const sink = render()
    const focus = vi.spyOn(sink, 'focus')
    act(() => window.dispatchEvent(new Event('pointerup')))
    focused.mockReturnValue(false)
    act(() => pending?.(0))
    expect(focus).not.toHaveBeenCalled()
  })

  it('cancels pending focus when text editing deactivates', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 7))
    const cancel = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancel)
    render()
    act(() => window.dispatchEvent(new Event('pointerup')))
    render(false)
    expect(cancel).toHaveBeenCalledWith(7)
  })

  it('keeps keyboard focus in the field when a toolbar button is pressed while typing, so the next Space is text', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const sink = render()
    expect(document.activeElement).toBe(sink)
    const button = document.createElement('button')
    const icon = document.createElement('span')
    button.append(icon)
    document.body.append(button)
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void icon.dispatchEvent(press))
    // A pressed button would otherwise take focus until the next frame, and a Space typed in
    // between would press it again (a second Undo) instead of reaching the document.
    expect(press.defaultPrevented).toBe(true)
    button.remove()
  })

  it('leaves presses alone when the field is not focused (Tab to a button, typing in another field)', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    render()
    const input = document.createElement('input')
    const button = document.createElement('button')
    document.body.append(input, button)
    input.focus()
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void button.dispatchEvent(press))
    expect(press.defaultPrevented).toBe(false)
    input.remove()
    button.remove()
  })
})

describe('TextSink and a menu opened with the pointer', () => {
  /** A menu button beside the sink, and the frame after a pointerup, run by hand. */
  const setUp = () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => frames.push(callback)))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(
      <>
        <MenuButton trigger={({ toggle }) => <button type="button" data-testid="file" onClick={toggle}>File</button>}>
          <MenuItem label="Open" onSelect={() => undefined} testId="open" />
          <MenuItem label="Export" onSelect={() => undefined} testId="export" />
        </MenuButton>
        <input data-testid="name" />
        <TextSink active onText={() => undefined} onKey={() => false} />
      </>,
    ))
    const find = (id: string) => host!.querySelector<HTMLElement>(`[data-testid=${id}]`)
    return {
      find,
      sink: host.querySelector('textarea')!,
      /** A press and its click, as a browser sends them; the frame after it waits for `frame`. */
      click: (target: HTMLElement) => act(() => {
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        target.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        if (target.dispatchEvent(down)) target.focus()
        target.dispatchEvent(new Event('pointerup', { bubbles: true }))
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        target.click()
      }),
      frame: () => act(() => frames.splice(0).forEach((run) => run(0))),
      press: (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))),
    }
  }

  it('leaves the keyboard in the menu a click opened, so its arrows and Enter are the menu\'s', () => {
    const { find, sink, click, frame, press } = setUp()
    expect(document.activeElement).toBe(sink)
    click(find('file')!)
    expect(document.activeElement).toBe(find('open'))
    frame()
    expect(document.activeElement).toBe(find('open'))
    press('ArrowDown')
    expect(document.activeElement).toBe(find('export'))
  })

  it('takes the keyboard back when that menu closes, by Escape or a choice', () => {
    const { find, sink, click, frame, press } = setUp()
    click(find('file')!)
    frame()
    press('Escape')
    expect(find('open')).toBeNull()
    expect(document.activeElement).toBe(sink)
    click(find('file')!)
    frame()
    click(find('export')!)
    expect(find('open')).toBeNull()
    expect(document.activeElement).toBe(sink)
  })

  it('leaves a field the person goes to from the menu alone, and a button they reach later by Tab', () => {
    const { find, click, frame } = setUp()
    click(find('file')!)
    frame()
    act(() => find('name')!.focus())
    expect(document.activeElement).toBe(find('name'))
    act(() => find('file')!.focus())
    expect(document.activeElement).toBe(find('file'))
  })
})
