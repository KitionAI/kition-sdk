// No crate of crates/media reads its package's version: what an encoder or a writer names in a
// file is its own OUTPUT_REVISION (crates/media/README.md, "What a file says of its writer"), so
// that a release alone changes no byte of any movie.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const media = fileURLToPath(new URL('../crates/media/', import.meta.url))

it('no media crate writes the version of its package', () => {
  const sources = fs
    .readdirSync(media, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(media, entry.name, 'src')))
    .flatMap((entry) => fs.readdirSync(path.join(media, entry.name, 'src'), { recursive: true }).map((file) => path.join(entry.name, 'src', file)))
    .filter((file) => file.endsWith('.rs') && !/(^|[/\\])tests?\.rs$|_tests\.rs$/.test(file))
  expect(sources.length).toBeGreaterThan(100)
  const versioned = sources.filter((file) => /CARGO_PKG_VERSION|CARGO_CRATE_VERSION/.test(fs.readFileSync(path.join(media, file), 'utf8')))
  expect(versioned).toEqual([])
})
