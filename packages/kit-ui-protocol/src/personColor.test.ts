import { expect, it } from 'vitest'
import { colourOf, parseLease, parsePeers, parsePresence, PERSON_COLORS, personColor } from './index'

it('uses a stable UTF-8 principal and preserves the first arrival on a collision', () => {
  expect(personColor('张三')).toBe('#5c7c9b')
  expect(personColor('id27')).toBe('#5c7c9b')
  const assignments = new Map([['张三', '#5c7c9b'], ['another', '#CE4054']])
  expect(personColor('id27', assignments)).toBe('#278457')
  expect(personColor('张三', assignments)).toBe('#5c7c9b')
  expect(assignments.size).toBe(2)
  const full = new Map(PERSON_COLORS.map((c, i) => [String(i), c]))
  expect(personColor('id27', full)).toBe('#5c7c9b')
})

it('carries both ends across fields and objects and drops a malformed range atomically', () => {
  const anchor = { object: 'b', field: 'body', offset: 13 }
  const focus = { object: 'a', field: 'title', offset: 0 }
  const presence = { selection: ['a'], caret: focus, textRange: { anchor, focus }, viewport: { page: 4 } }
  expect(parsePresence(presence)).toEqual(presence)
  const peer = { principal: 'id27', name: 'Lee', ...presence }
  expect(parsePeers([peer])).toEqual([{ ...peer, color: '' }])
  for (const invalid of [null, { anchor }, { focus }, { anchor, focus: { ...focus, offset: -1 } }]) {
    expect(parsePresence({ ...presence, textRange: invalid })).toEqual({ selection: ['a'], caret: focus, viewport: { page: 4 } })
  }
})

it('keeps wire colors in peer and lease data and resolves them only for display', () => {
  const holder = { principalId: 'id27', self: false, name: 'Lee' }
  for (const color of [undefined, '', 'bad color', '#abc123']) {
    const peer = parsePeers([{ principal: holder.principalId, name: holder.name, color }])[0]!
    const lease = parseLease({ scope: 'x', holder: { ...holder, color } })
    expect(peer.color).toBe(color ?? '')
    expect(colourOf(peer.principal, peer.color)).toBe(color === '#abc123' ? color : '#5c7c9b')
    expect(lease).toEqual({ scope: 'x', holder: { ...holder, ...(color !== undefined && { color }) } })
  }
  expect(parseLease({ scope: 'x', holder })!.holder).not.toHaveProperty('color')
  expect(colourOf('id27', '#aBc')).toBe('#aabbcc')
  for (const bad of [null, [], {}, { scope: 'x', holder: { name: 'Lee' } }, { scope: 'x', holder: { ...holder, self: 'yes' } }]) expect(parseLease(bad)).toBeNull()
})
