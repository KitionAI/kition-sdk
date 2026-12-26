// Every dependency a crate declares is one its own Rust sources name: an unused one is built, licensed
// and kept up to date for nothing.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const crates = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'crates')

const sources = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.rs'))
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8').replace(/^\s*\/\/.*$/gm, ''))
    .join('\n')

it('no crate declares a dependency its sources do not name', () => {
  const unused = []
  for (const crate of fs.readdirSync(crates)) {
    const manifest = path.join(crates, crate, 'Cargo.toml')
    if (!fs.existsSync(manifest)) continue
    const rust = sources(path.join(crates, crate))
    let table = ''
    for (const line of fs.readFileSync(manifest, 'utf8').split('\n')) {
      const header = /^\[(.+)\]\s*$/.exec(line)
      if (header) table = header[1]
      const name = header ? /(?:^|\.)(?:dev-|build-)?dependencies\.([\w-]+)$/.exec(table)?.[1] : /(?:^|\.)(?:dev-|build-)?dependencies$/.test(table) ? /^([\w-]+)\s*[=.]/.exec(line)?.[1] : undefined
      if (name && !new RegExp(`(?<![\\w:])${name.replaceAll('-', '_')}::|\\buse ${name.replaceAll('-', '_')}(;| as )`).test(rust)) unused.push(`${crate}: ${name}`)
    }
  }
  expect(unused).toEqual([])
})
