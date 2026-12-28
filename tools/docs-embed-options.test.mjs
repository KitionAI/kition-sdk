// The options table of docs/platform/reference/embed.md is `EmbedOptions` (packages/embed/src/types.ts):
// a page that copies an option from the documentation has one that exists, and every option is there.
// So are the options of every example and instruction in the Markdown of this repository.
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

/** Every page of the repository a person reads: the READMEs, docs/ and the templates. */
function pages() {
  const found = ['README.md', ...['packages', 'base/packages'].flatMap((packages) => fs.readdirSync(path.join(root, packages)).map((name) => `${packages}/${name}/README.md`))].filter((file) => fs.existsSync(path.join(root, file)))
  const walk = (folder) => {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const at = `${folder}/${entry.name}`
      if (entry.isDirectory()) walk(at)
      else if (entry.name.endsWith('.md')) found.push(at)
    }
  }
  walk('docs')
  walk('base/docs')
  walk('base/templates')
  return found
}

/** The code of a page: its fenced blocks, and the code inside its sentences. */
function code(text) {
  const fences = [...text.matchAll(/^( *)```\w*\n([\s\S]*?)^\1```/gm)]
  const rest = fences.reduce((left, fence) => left.replace(fence[0], '\n'), text)
  return [...fences.map((fence) => fence[2]), ...[...rest.matchAll(/`([^`]+)`/g)].map((span) => span[1])]
}

/** The names an object literal gives; a literal that is not one gives none. */
const names = (literal) => (literal && ts.isObjectLiteralExpression(literal) ? literal.properties.flatMap((property) => (property.name && property.name.getText() ? [property.name.getText()] : [])) : [])

/** The options `text` gives to `mount` of `object`, and those of the kits in them. */
function mounts(text, object) {
  const found = { options: [], kit: [] }
  for (const part of code(text)) {
    if (!part.includes(`${object}.mount(`)) continue
    const source = ts.createSourceFile('part.ts', part, ts.ScriptTarget.Latest, true)
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.expression.getText() === `${object}.mount`) {
        const options = node.arguments[1]
        found.options.push(names(options))
        for (const property of options && ts.isObjectLiteralExpression(options) ? options.properties : []) {
          if (!ts.isPropertyAssignment(property)) continue
          if (property.name.getText() === 'kit') found.kit.push(names(property.initializer))
          if (property.name.getText() === 'kits' && ts.isArrayLiteralExpression(property.initializer)) found.kit.push(...property.initializer.elements.map(names))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

describe('the embed reference', () => {
  it('lists the options of EmbedOptions and no others', () => {
    const page = read('docs/platform/reference/embed.md')
    const section = page.slice(page.indexOf('### `EmbedOptions`')).split(/\n\n(?=[^|])/)[0]
    const rows = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1])
    expect(rows.length).toBeGreaterThan(5)
    expect([...rows].sort()).toEqual(members('packages/embed/src/types.ts', 'EmbedOptions').sort())
  })

  it('names the members of EmbedKit where it describes it', () => {
    const [, listed] = /^- \*\*`EmbedKit`\*\* `\{ ([^}]+) \}`/m.exec(read('docs/platform/reference/embed.md'))
    expect(listed.split(', ').map((name) => name.replace('?', ''))).toEqual(members('packages/embed/src/types.ts', 'EmbedKit'))
  })
})

describe('an example or an instruction in any page', () => {
  const kit = members('packages/embed/src/types.ts', 'EmbedKit')

  it.each([
    ['KitionEmbed', 'EmbedOptions', 10],
    ['KitionViewer', 'EmbedViewerOptions', 3],
  ])('gives %s.mount options that exist', (object, type, least) => {
    const options = members('packages/embed/src/types.ts', type)
    const given = pages().map((page) => ({ page, ...mounts(read(page), object) }))
    expect(given.flatMap((one) => one.options.filter((list) => list.length)).length).toBeGreaterThanOrEqual(least)
    expect(given.flatMap((one) => one.options.flat().filter((name) => !options.includes(name)).map((name) => `${one.page}: ${name}`))).toEqual([])
    expect(given.flatMap((one) => one.kit.flat().filter((name) => ![...kit, 'extensions'].includes(name)).map((name) => `${one.page}: ${name} of a kit`))).toEqual([])
  })

  it('tells nobody to give the option that is not there, in a sentence either', () => {
    expect(pages().filter((page) => /`model: true`|\bmodel: true\b/.test(read(page)))).toEqual([])
  })
})
