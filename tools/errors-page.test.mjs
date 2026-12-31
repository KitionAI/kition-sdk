// docs/sdk/errors.md lists every error code there is, and none there is not.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test } from 'vitest'

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8')
const page = read('docs/sdk/errors.md')
const schema = JSON.parse(read('base/schemas/mcp-tools.schema.json')).$defs.error.properties.code.enum

/** The words in code spans of a text. */
const words = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1])

/** The text of a `## ` section of the page. */
function section(heading) {
  const start = page.indexOf(`\n## ${heading}\n`)
  expect(start, heading).toBeGreaterThan(-1)
  const end = page.indexOf('\n## ', start + 1)
  return page.slice(start, end < 0 ? undefined : end)
}

/** The codes in the first column of a section's tables whose header is `head`. */
const listed = (heading, head) =>
  section(heading)
    .split(`| ${head} |`)
    .slice(1)
    .flatMap((table) => table.split('\n\n')[0].split('\n').slice(2))
    .flatMap((row) => words(row.split('|')[1]))
    .sort()

/** Every string in the declaration of `name` in a TypeScript file: a variable, a type, or a parameter of a class's constructor. */
function strings(path, name) {
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)
  const found = []
  const collect = (node) => {
    if (ts.isStringLiteralLike(node)) found.push(node.text)
    ts.forEachChild(node, collect)
  }
  const visit = (node) => {
    const declares = ts.isVariableDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isParameter(node)
    if (declares && node.name.getText() === name) collect(node)
    else ts.forEachChild(node, visit)
  }
  visit(source)
  expect(found.length, `${path}: ${name}`).toBeGreaterThan(0)
  return found.sort()
}

test("the codes of an agent's call are those of the tools' schema", () => {
  expect(listed("The codes of an agent's call", 'Code')).toEqual([...schema].sort())
  expect(page).toContain('nineteen codes')
  expect(schema).toHaveLength(19)
})

test("the codes an editor's agent port answers are the schema's without the ones the page names", () => {
  const without = words(page.match(/without\s+the\s+five\s+codes\s+that\s+are\s+about[^(]*\(([^)]*)\)/)[1])
  expect(without).toHaveLength(5)
  const port = schema.filter((code) => !without.includes(code)).sort()
  expect(strings('packages/embed/src/agent.ts', 'CODES')).toEqual(port)
  expect(strings('packages/embed/src/agent.ts', 'AgentErrorCode')).toEqual(port)
})

test("the codes of EmbedError are the type's", () => {
  expect(listed('The codes in your page', 'Code')).toEqual(strings('packages/embed/src/errors.ts', 'code'))
})

test("the reasons a page's service gives are the protocol's", () => {
  expect(listed('The codes your services answer', '`reason`')).toEqual(strings('base/packages/kit-ui-protocol/src/index.ts', 'SERVICE_ERROR_REASONS'))
})

test('the sample handles every code of an agent, by its name or as `failed`', () => {
  const sample = page.match(/```ts\n(type KitError[\s\S]*?)```/)[1]
  const cases = [...sample.matchAll(/case '([^']+)':/g)].map((match) => match[1])
  expect([...cases, 'failed'].sort()).toEqual([...schema].sort())
})
