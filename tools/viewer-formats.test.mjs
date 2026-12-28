import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { viewerFormatsTable, withTable } from './viewer-formats.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('the table of files the viewer opens (docs/sdk/viewer.md)', () => {
  it('is generated from the published kits\' kit.json', () => {
    const page = fs.readFileSync(path.join(root, 'docs/sdk/viewer.md'), 'utf8')
    expect(withTable(page, viewerFormatsTable())).toBe(page)
  })

  it('lists every published kit once, with the extensions its kit.json gives', () => {
    const table = viewerFormatsTable()
    const published = JSON.parse(fs.readFileSync(path.join(root, 'base/published-kits.json'), 'utf8'))
    const listed = [...table.matchAll(/^\| `kit\.([a-z]+)` \|/gm)].map((match) => match[1])
    expect(listed.sort()).toEqual([...published].sort())
    expect(table).toContain('| `kit.sheet` | `.ksheet`, `.xlsx`, `.xlsm`, `.xltx` | `.xltm`, `.xls`, `.xlt`, `.et`, `.ett`, `.xlsb`, `.ods`, `.csv` |')
  })
})
