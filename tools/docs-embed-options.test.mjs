// The options table of docs/platform/reference/embed.md is `EmbedOptions` (packages/embed/src/types.ts):
// a page that copies an option from the documentation has one that exists, and every option is there.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

/** The members of the object type `name` of `file`. */
function members(file, name) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest)
  const type = source.statements.find((statement) => ts.isTypeAliasDeclaration(statement) && statement.name.text === name)
  return type.type.members.map((member) => member.name.text)
}

describe('the embed reference', () => {
  it('lists the options of EmbedOptions and no others', () => {
    const page = read('docs/platform/reference/embed.md')
    const section = page.slice(page.indexOf('### `EmbedOptions`')).split(/\n\n(?=[^|])/)[0]
    const rows = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1])
    expect(rows.length).toBeGreaterThan(5)
    expect([...rows].sort()).toEqual(members('packages/embed/src/types.ts', 'EmbedOptions').sort())
  })
})
