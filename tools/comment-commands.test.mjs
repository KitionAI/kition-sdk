import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkCommon, checkPublished } from './check-common.mjs'
import { COMMENT_COMMANDS, COMMENT_OWN, COMMENT_TODO, commentProblems, commentVerdict } from './comment-commands.mjs'
import { PUBLISHED_KITS } from './published-kits.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const folder = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-commands-'))
  dirs.push(dir)
  return dir
}

const text = { type: 'string' }
const needed = (node) => ({ ...node, required: true })
const COMMENT = { type: 'object', properties: { id: needed(text), author: needed(text), name: text, body: needed(text), created: text } }
const THREAD = {
  type: 'object',
  properties: { id: needed(text), anchor: { type: 'object', required: true }, resolved: { type: 'boolean', required: true }, orphaned: { type: 'boolean' }, comments: { type: 'array', required: true, items: COMMENT } },
}
const answer = (properties) => ({ type: 'object', additionalProperties: false, properties })

/** The seven commands in their one form, as an engine lists them. */
function right() {
  const command = (id, schema, outputSchema) => ({ id, title: id, mutates: id !== 'comment.list', enabled: true, schema, outputSchema })
  const id = needed(text)
  const anchor = { type: 'object', required: true }
  const mentions = { type: 'array' }
  return [
    command('comment.list', { resolved: { type: 'boolean' }, author: text }, answer({ threads: { type: 'array', required: true, items: THREAD } })),
    command('comment.add', { anchor, body: needed(text), mentions }, answer({ id })),
    command('comment.reply', { id, body: needed(text), mentions }, answer({ id })),
    command('comment.edit', { id, body: needed(text), mentions }, answer({})),
    command('comment.resolve', { id, resolved: { type: 'boolean' } }, answer({})),
    command('comment.move', { id, anchor }, answer({})),
    command('comment.delete', { id }, answer({})),
  ]
}

/** The one form with `change` made to command `id`, and what the check says of it. */
function changed(id, change, kit = 'sample') {
  const commands = right()
  const at = commands.findIndex((command) => command.id === id)
  const made = change(commands[at])
  if (made === null) commands.splice(at, 1)
  return commentProblems(kit, commands)
}

/** What `COMMENT_OWN` lists for `kit`, put into the one form. */
function withOwn(kit) {
  const commands = right()
  for (const own of COMMENT_OWN[kit] ?? []) {
    const command = commands.find((candidate) => candidate.id === own.command)
    for (const name of own.params) command.schema[name] = { type: 'string' }
    for (const name of own.loose ?? []) command.schema[name] = { ...command.schema[name], required: false }
    for (const name of own.answers ?? []) command.outputSchema.properties[name] = { type: 'array' }
  }
  return commands
}

describe('the one form of the comment commands (CM-C2a)', () => {
  it('takes the form as the shared implementation lists it', () => {
    expect(commentProblems('sample', right())).toEqual([])
    expect(right().map((command) => command.id)).toEqual(Object.keys(COMMENT_COMMANDS))
  })

  it('names each way a parameter differs', () => {
    expect(changed('comment.move', () => null)).toEqual(['comment.move is not offered to an agent'])
    expect(changed('comment.reply', (command) => delete command.schema.mentions)).toEqual(['comment.reply takes no "mentions"'])
    expect(changed('comment.edit', (command) => (command.schema.comment = text))).toEqual(['comment.edit takes "comment", which its one form does not have'])
    expect(changed('comment.add', (command) => (command.schema.anchor = { type: 'object' }))).toEqual(['comment.add does not require "anchor"'])
    expect(changed('comment.resolve', (command) => (command.schema.resolved = needed({ type: 'boolean' })))).toEqual(['comment.resolve requires "resolved", which may be left out'])
    expect(changed('comment.delete', (command) => (command.schema.id = needed({ type: 'integer' })))).toEqual(['comment.delete takes an "id" that is not a string: it is "thread:…" or "comment:…"'])
  })

  it('names each way an answer differs', () => {
    const answers = (id, outputSchema) => changed(id, (command) => (command.outputSchema = outputSchema))
    expect(answers('comment.edit', undefined)).toEqual(['comment.edit does not say what it answers: declare {}'])
    expect(answers('comment.resolve', { type: 'null' })).toEqual(['comment.resolve answers a value of the type "null", not {}'])
    expect(answers('comment.resolve', answer({ ok: { type: 'boolean' } }))).toEqual(['comment.resolve answers "ok" too: it answers {} and nothing else'])
    expect(answers('comment.move', { type: 'object', properties: {} })).toEqual(['comment.move leaves its answer open (additionalProperties): it answers {} and nothing else'])
    expect(answers('comment.add', answer({ id: needed(text), comment: text }))).toEqual(['comment.add answers "comment" too: it answers { id } and nothing else'])
    expect(answers('comment.reply', answer({ id: text }))).toEqual(['comment.reply does not declare "id" as required in its answer'])
    expect(answers('comment.list', { type: 'array' })).toEqual(['comment.list answers a bare list, not { threads: [...] }'])
    const threads = { type: 'array', required: true, items: { type: 'object', properties: { ...THREAD.properties, resolved: { type: 'boolean' } } } }
    expect(answers('comment.list', answer({ threads }))).toEqual(['comment.list does not declare "resolved" of a thread as required'])
    const comments = { type: 'array', required: true, items: { type: 'object', properties: { id: needed(text), body: needed(text) } } }
    expect(answers('comment.list', answer({ threads: { ...threads, items: { type: 'object', properties: { ...THREAD.properties, comments } } } }))).toEqual([
      'comment.list does not declare "comments[].author" of a thread as required',
    ])
  })

  it('takes what a kit has of its own in that kit alone, and only while it has it', () => {
    for (const kit of Object.keys(COMMENT_OWN)) {
      const commands = withOwn(kit)
      expect(commentVerdict(kit, commands, { published: true, todo: [] }), kit).toEqual({ status: 'pass', messages: [] })
      expect(commentProblems('sample', commands), kit).not.toEqual([])
      const stale = commentVerdict(kit, right(), { published: true, todo: [] })
      expect(stale.status, kit).toBe('fail')
      for (const own of COMMENT_OWN[kit]) {
        expect(own.why, kit).toBeTruthy()
        expect(stale.messages.filter((message) => message.startsWith(`has no longer what COMMENT_OWN lists of ${own.command}: take "${own.params[0]}"`)), kit).toHaveLength(1)
      }
    }
    // What is to go again has the day it was allowed.
    for (const own of COMMENT_OWN.pdf.filter((entry) => entry.loose)) expect(own.since).toMatch(/^\d{4}-\d\d-\d\d$/)
  })

  it('lets a listed kit be changed later, and fails one that is right and still listed', () => {
    const wrong = right().filter((command) => command.id !== 'comment.delete')
    const problems = ['comment.delete is not offered to an agent']
    expect(commentVerdict('sample', wrong, { todo: ['sample'] })).toEqual({ status: 'warn', messages: problems })
    expect(commentVerdict('sample', wrong, { published: true, todo: ['sample'] })).toEqual({ status: 'warn', messages: problems })
    expect(commentVerdict('sample', wrong, { todo: [] })).toEqual({ status: 'fail', messages: problems })
    const listed = commentVerdict('sample', right(), { published: true, todo: ['sample'] })
    expect(listed.status).toBe('fail')
    expect(listed.messages[0]).toMatch(/^has the one form: take it off COMMENT_TODO/)
    // The kit's own repository cannot change the SDK's list: it is told, and passes.
    expect(commentVerdict('sample', right(), { todo: ['sample'] }).status).toBe('info')
    expect(commentVerdict('sample', right(), { published: true, todo: [] })).toEqual({ status: 'pass', messages: [] })
  })

  it('lists the same kits as the page does under "Departures today"', () => {
    const page = fs.readFileSync(path.join(root, 'docs/platform/sets/common.md'), 'utf8')
    const departures = page.slice(page.indexOf('### 11.1 Departures today'))
    const named = [...departures.matchAll(/^\| CM-C2a \| ([^|]+) \|/gm)].flatMap((row) => row[1].split(',').map((name) => name.trim().toLowerCase()))
    expect(named.sort()).toEqual([...COMMENT_TODO].sort())
    expect(COMMENT_TODO.filter((kit) => !PUBLISHED_KITS.includes(kit))).toEqual([])
    expect(Object.keys(COMMENT_OWN).filter((kit) => !PUBLISHED_KITS.includes(kit))).toEqual([])
  })
})

/** A kit repository in a temporary folder: kit.json and the command list. */
function repository(commands, { agentCommands, manifest = {} } = {}) {
  const dir = folder()
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ id: 'kit.sample', common: '1.0', exports: [], ...manifest }))
  fs.writeFileSync(path.join(dir, 'commands.json'), JSON.stringify(agentCommands ? { commands, agentCommands } : commands))
  return dir
}

describe('check-common --repo (CM-C2a)', () => {
  const rule = async (dir) => (await checkCommon(dir, { commands: path.join(dir, 'commands.json') })).rules.find((entry) => entry.rule === 'CM-C2a')

  it("compares what an agent is offered: less what the kit closes, and the kit's agent face when it has one", async () => {
    expect((await rule(repository(right()))).status).toBe('pass')
    const closed = await rule(repository(right(), { manifest: { agent: { editorOnly: { 'comment.move': 'nothing' } } } }))
    expect(closed).toMatchObject({ status: 'fail', messages: ['comment.move is not offered to an agent'] })
    // The editor's own form is not an agent's.
    const editors = right().map((command) => (command.id === 'comment.edit' ? { ...command, schema: { ...command.schema, comment: text } } : command))
    expect((await rule(repository(editors))).status).toBe('fail')
    expect((await rule(repository(editors, { agentCommands: right() }))).status).toBe('pass')
    // What Kition closes in every kit is not an agent's either.
    const persons = right().map((command) => (['comment.add', 'comment.reply'].includes(command.id) ? { ...command, schema: { ...command.schema, author: text, name: text, created: text } } : command))
    expect((await rule(repository(persons))).status).toBe('pass')
  })

  it('asks nothing of a kit without comments, and takes an exemption', async () => {
    expect((await rule(repository([]))).status).toBe('n/a')
    const wrong = right().filter((command) => command.id !== 'comment.delete')
    const exempt = repository(wrong, { manifest: { commonExempt: [{ rule: 'CM-C', reason: 'the kit has comments of its own' }] } })
    expect((await rule(exempt)).status).toBe('exempt')
  })
})

/** The packages of every published kit in a folder, each with an engine listing `commands(kit)`. */
function packages(commands) {
  const dir = folder()
  for (const kit of PUBLISHED_KITS) {
    const engine = path.join(dir, `${kit}-ui`, 'engine')
    fs.mkdirSync(engine, { recursive: true })
    fs.writeFileSync(path.join(dir, `${kit}-ui`, 'kit.json'), JSON.stringify({ id: `kit.${kit}`, engine: { module: 'engine', class: 'Doc', runtime: 'ts-worker' } }))
    fs.writeFileSync(path.join(engine, 'package.json'), '{"type":"module"}')
    fs.writeFileSync(
      path.join(engine, 'engine.js'),
      `const commands = ${JSON.stringify(JSON.stringify(commands(kit)))}\nexport class Doc {\n  static create() { return new Doc() }\n  commands() { return commands }\n}\n`,
    )
  }
  return dir
}

describe('check-common --published', () => {
  it('fails on the packages that are right and still listed, by kit', async () => {
    const reports = await checkPublished({ kits: packages(withOwn) })
    expect(reports.map((report) => report.kit)).toEqual(PUBLISHED_KITS)
    for (const report of reports) {
      expect(report.status, report.kit).toBe(COMMENT_TODO.includes(report.kit) ? 'fail' : 'pass')
      if (report.status === 'fail') expect(report.messages[0]).toMatch(/^has the one form/)
    }
  })

  it('warns of a listed package that differs, exits 0, and exits 1 on one that does not load', () => {
    const wrong = (kit) => (COMMENT_TODO.includes(kit) ? withOwn(kit).filter((command) => command.id !== 'comment.delete') : withOwn(kit))
    const dir = packages(wrong)
    const run = () => spawnSync(process.execPath, [path.join(root, 'tools/check-common.mjs'), '--published', '--kits', dir], { encoding: 'utf8' })
    const good = run()
    expect(good.status, good.stdout + good.stderr).toBe(0)
    expect(good.stdout).toContain('comment.delete is not offered to an agent')
    expect(good.stdout).toContain(`${COMMENT_TODO.length} to be changed, 0 fail`)
    fs.rmSync(path.join(dir, 'doc-ui', 'engine'), { recursive: true })
    const bad = run()
    expect(bad.status).toBe(1)
    expect(bad.stdout).toContain('the package has no engine')
  })
})
