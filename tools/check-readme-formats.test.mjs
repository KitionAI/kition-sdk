// tools/check-readme-formats.mjs: a kit's README names the formats of its kit.json, no more and no fewer.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { checkFormats } from './check-readme-formats.mjs'

const tool = fileURLToPath(new URL('./check-readme-formats.mjs', import.meta.url))
const manifest = {
  formats: [{ extensions: ['kfilm'] }, { extensions: ['srt'] }],
  creates: [{ extension: 'kfilm' }],
  exports: [{ extension: 'mp4' }, { extension: 'wav' }],
}
const readme = (...rows) => ['# Kition Film', '', '### Formats', '', '| Opens | Creates | Exports |', '| --- | --- | --- |', ...rows, '', 'Nothing else opens a `.mov`.', ''].join('\n')
const right = '| `.kfilm`; `.srt` (to read) | `.kfilm` | Video: `.mp4`<br />Sound: `.wav` |'

const made = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('check-readme-formats', () => {
  it('takes the extensions of kit.json in their columns, in one row or in several', () => {
    expect(checkFormats(readme(right), manifest)).toEqual([])
    expect(checkFormats(readme('| `.kfilm` | `.kfilm` | `.mp4` |', '| `.srt` | | `.wav` |'), manifest)).toEqual([])
  })

  it('reads every row, so an extension of a second one that kit.json does not have is a finding', () => {
    expect(checkFormats(readme(right, '| — | — | `.bogus` |'), manifest)).toEqual(["the formats table's Exports column names .bogus, which kit.json's exports does not have"])
  })

  it('asks for an extension to be written as code', () => {
    expect(checkFormats(readme(`${right.slice(0, -2)}, .mov |`), manifest)).toEqual(["the formats table's Exports column names .mov as plain text; write an extension as code"])
    expect(checkFormats(readme('| `.kfilm`, .srt | `.kfilm` | `.mp4`, `.wav` |'), manifest)).toEqual([
      "the formats table's Opens column lacks .srt (kit.json's formats)",
      "the formats table's Opens column names .srt as plain text; write an extension as code",
    ])
  })

  it('reports a table that is missing, has no row or a row of other columns', () => {
    expect(checkFormats('# Kition Film\n', manifest)).toEqual(['no table "| Opens | Creates | Exports |" under "### Formats"'])
    expect(checkFormats(readme(), manifest)).toHaveLength(3)
    expect(checkFormats(readme(right, '| `.kfilm` | `.kfilm` |'), manifest)).toEqual(['the formats table has a row of 2 cells; it has 3 columns'])
  })

  it('takes only what a reader sees as the table', () => {
    const noLine = ['the formats table has no line "| --- | --- | --- |" under its head, so it is not shown as a table']
    expect(checkFormats(readme(right).replace('| --- | --- | --- |', 'What it opens:'), manifest)).toEqual(noLine)
    expect(checkFormats(readme(right).replace('| --- | --- | --- |', '| --- | --- |'), manifest)).toEqual(noLine)
    expect(checkFormats(readme(right).replace('| --- | --- | --- |', '|:---|:-:|--:|'), manifest)).toEqual([])
    const shown = ['````md', '```', readme(right), '````'].join('\n')
    for (const text of [shown, shown.replaceAll('\n', '\r\n')]) expect(checkFormats(text, manifest)).toEqual(['no table "| Opens | Creates | Exports |" under "### Formats"'])
    expect(checkFormats(['```md', 'a fence with words after it closes nothing', '```js', '```', readme(right)].join('\n'), manifest)).toEqual([])
  })

  it('ends the table at a heading, with or without an empty line before it', () => {
    const next = (heading, row = right) => readme(row).replace('\n\nNothing else', `\n${heading}\n\nNothing else`)
    expect(checkFormats(next('## Build'), manifest)).toEqual([])
    expect(checkFormats(next('## Notes | audio | `.wav`', right.replace('<br />Sound: `.wav`', '')), manifest)).toEqual(["the formats table's Exports column lacks .wav (kit.json's exports)"])
  })

  it('reads a row without the bars at its ends, and every piece of code', () => {
    expect(checkFormats(readme(right, '— | — | `.bogus`'), manifest)).toEqual(["the formats table's Exports column names .bogus, which kit.json's exports does not have"])
    expect(checkFormats(readme(`${right.slice(0, -2)} \`.wav, .bogus\` |`), manifest)).toEqual(["the formats table's Exports column has the code `.wav, .bogus`; code there is one extension, like `.md`"])
    expect(checkFormats(readme(`${right.slice(0, -2)} \`\`.bogus\`\` |`), manifest)).toEqual(["the formats table's Exports column names .bogus, which kit.json's exports does not have"])
  })

  it('exits 0, 1 for a finding and 2 for a repository it cannot read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-formats-'))
    made.push(dir)
    const run = () => {
      try {
        execFileSync(process.execPath, [tool, '--repo', dir], { stdio: 'pipe' })
        return 0
      } catch (error) {
        return error.status
      }
    }
    expect(run()).toBe(2)
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(manifest))
    fs.writeFileSync(path.join(dir, 'README.md'), readme(right))
    expect(run()).toBe(0)
    fs.writeFileSync(path.join(dir, 'README.md'), readme(right.replace('`.wav`', '`.aif`')))
    expect(run()).toBe(1)
  })
})
