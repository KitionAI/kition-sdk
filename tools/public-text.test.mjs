import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const repo = fileURLToPath(new URL('..', import.meta.url))
/** A repository nobody outside can open, so nothing here may send a reader to it (written in two parts: this file is searched too). */
const PRIVATE = ['kition', 'plan'].join('-')
/** Other makers' products, which the source and the platform's rules do not name as what they follow (in parts, as above). */
const PRODUCTS = [['W', 'PS'], ['e', 'gui'], ['Fig', 'ma'], ['Goo', 'gle (Docs|Sheets|Slides)']].map((parts) => parts.join('')).join('|')

/** The lines `git grep` finds, tracked or not. */
function lines(...args) {
  try {
    return execFileSync('git', ['grep', '-n', '--untracked', ...args], { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  } catch (error) {
    // git grep exits 1 when it finds nothing.
    if (error.status !== 1) throw error
    return []
  }
}

it('names no private repository in a public file', () => {
  expect(lines(PRIVATE)).toEqual([])
})

it('names no other product as the model of what the source and the platform do', () => {
  expect(lines('-wE', PRODUCTS, '--', 'crates', 'packages', 'docs/platform', 'docs/architecture', 'docs/standards')).toEqual([])
})
