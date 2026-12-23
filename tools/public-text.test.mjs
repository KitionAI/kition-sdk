import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const repo = fileURLToPath(new URL('..', import.meta.url))
/** A repository nobody outside can open, so nothing here may send a reader to it (written in two parts: this file is searched too). */
const PRIVATE = ['kition', 'plan'].join('-')

it('names no private repository in a public file', () => {
  let found = ''
  try {
    found = execFileSync('git', ['grep', '-n', '--untracked', PRIVATE], { cwd: repo, encoding: 'utf8' })
  } catch (error) {
    // git grep exits 1 when it finds nothing.
    if (error.status !== 1) throw error
  }
  expect(found.trim().split('\n').filter(Boolean)).toEqual([])
})
