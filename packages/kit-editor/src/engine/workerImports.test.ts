/**
 * What a worker's bundle takes in. A worker has no page: React in its bundle asks for `process`, which
 * no browser has, and the worker ends before its first answer, so no document opens in a kit that ships it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const SOURCES = path.join(__dirname, '..')

/** The file an import of `from` names, `null` for a package. */
function fileOf(from: string, name: string): string | null {
  if (!name.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), name)
  return ['', '.ts', '.tsx', '/index.ts'].map((end) => base + end).find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()) ?? null
}

/** The packages the bundle of `entry` takes in, each with the files that lead to it. */
function packagesOf(entry: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  const ways = new Map([[entry, [path.relative(SOURCES, entry)]]])
  for (const [file, way] of ways) {
    const source = fs.readFileSync(file, 'utf8')
    for (const [, types, name] of source.matchAll(/^(?:import|export)\s+(type\s)?(?:[^;'"]*?from\s+)?'([^']+)'/gm)) {
      if (types) continue
      const next = fileOf(file, name)
      if (!next) found.set(name, way)
      else if (!ways.has(next)) ways.set(next, [...way, path.relative(SOURCES, next)])
    }
  }
  return found
}

it('a worker loads nothing of the page', () => {
  const workers = fs.readdirSync(SOURCES, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.worker.ts'))
  expect(workers).toContain(path.join('engine', 'kitEngine.worker.ts'))
  for (const worker of workers) {
    const taken = packagesOf(path.join(SOURCES, worker))
    const page = [...taken].filter(([name]) => /^(react|react-dom|@kition\/tessera)(\/|$)/.test(name)).map(([name, way]) => `${name}: ${way.join(' > ')}`)
    expect(page, worker).toEqual([])
  }
})
