// @vitest-environment jsdom
// The kition-kits DeepSeek Harness plugin's side of the editor page's protocol (`client/frame.ts`):
// which keys of the editor it hands to DeepSeek Harness, and which one closes the tab.
import { describe, expect, it } from 'vitest'

import type { GatewayPageKey } from '../packages/gateway-page/src/index'
import { PageFrame } from '../plugins/deepseek-harness/kition-kits/src/client/frame'

/** The keys the plugin hands to DeepSeek Harness when the page sends each of `keys`. */
function handed(...keys: GatewayPageKey[]) {
  const element = document.createElement('iframe')
  document.body.replaceChildren(element)
  const given: GatewayPageKey[] = []
  const page = new PageFrame(element, { shortcut: (key) => void given.push(key) }, 'light', 'en')
  try {
    for (const key of keys) {
      window.dispatchEvent(new MessageEvent('message', { data: { kitionGatewayPage: 1, type: 'shortcut', key }, origin: location.origin, source: element.contentWindow }))
    }
    return given
  } finally {
    page.dispose()
  }
}

describe('the plugin and the key that closes a file (issue-close-key-by-letter)', () => {
  it('keeps the W a French keyboard types: the page asks to close as well', () => {
    expect(handed({ key: 'w', code: 'KeyZ', meta: true }, { key: 'W', code: 'KeyZ', ctrl: true })).toEqual([])
  })

  it('hands over the Z a French keyboard types where a US one has W', () => {
    const undo = { key: 'z', code: 'KeyW', meta: true }
    expect(handed(undo)).toEqual([undo])
  })

  it('keeps Cmd+W of a US keyboard and of one without Latin letters, and hands over every other key', () => {
    const others = [{ key: 'n', code: 'KeyN', meta: true }, { key: ',', code: 'Comma', meta: true }]
    expect(handed({ key: 'w', code: 'KeyW', meta: true }, { key: '\u0446', code: 'KeyW', ctrl: true }, ...others)).toEqual(others)
  })

  it('hands over the W with a second modifier key, of a French keyboard and of a US one', () => {
    const second = [{ key: 'W', shift: true }, { key: 'w', alt: true }, { key: 'w', ctrl: true }]
    const keys = ['KeyZ', 'KeyW'].flatMap((code) => second.map((key) => ({ ...key, code, meta: true })))
    expect(handed(...keys)).toEqual(keys)
  })
})
