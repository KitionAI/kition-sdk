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
  }
  return commands
}

/** The kits whose own parameters are to go again. */
const DATED = Object.keys(COMMENT_OWN).filter((kit) => COMMENT_OWN[kit].some((own) => own.since))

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

  it('names a parameter of another type, and a command that takes any', () => {
    const typed = (id, name, node) => changed(id, (command) => (command.schema[name] = node))
    expect(typed('comment.add', 'body', needed({ type: 'boolean' }))).toEqual(['comment.add takes a "body" that is not a string'])
    expect(typed('comment.resolve', 'resolved', text)).toEqual(['comment.resolve takes a "resolved" that is not a boolean'])
    expect(typed('comment.list', 'author', { type: 'boolean' })).toEqual(['comment.list takes an "author" that is not a string'])
    expect(typed('comment.reply', 'mentions', text)).toEqual(['comment.reply takes a "mentions" that is not an array'])
    expect(typed('comment.move', 'anchor', needed(text))).toEqual(['comment.move takes an "anchor" that is not an object'])
    expect(changed('comment.edit', (command) => (command.openParams = true))).toEqual(['comment.edit takes any parameter (openParams): it refuses one it does not have'])
    // An anchor's members are the kit's own, and it may be one of several forms.
    for (const anchor of [{ type: 'json' }, { 'x-khp-type': 'kdm.CommentAnchor' }, { oneOf: [{ type: 'object' }] }, { type: 'object', properties: { page: text } }]) expect(typed('comment.move', 'anchor', needed(anchor))).toEqual([])
    expect(typed('comment.reply', 'mentions', { 'x-khp-type': 'kdm.CommentMentions' })).toEqual([])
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

  it('names a member of an answer of another type', () => {
    const answers = (id, outputSchema) => changed(id, (command) => (command.outputSchema = outputSchema))
    const list = (thread) => answers('comment.list', answer({ threads: { type: 'array', required: true, items: { ...THREAD, properties: { ...THREAD.properties, ...thread } } } }))
    expect(answers('comment.add', answer({ id: needed({ type: 'integer' }) }))).toEqual(['comment.add does not declare "id" as a string in its answer'])
    expect(answers('comment.list', answer({ threads: needed({ type: 'object' }) }))).toEqual(['comment.list does not declare "threads" as an array in its answer'])
    expect(list({ resolved: needed(text) })).toEqual(['comment.list does not declare "resolved" as a boolean'])
    expect(list({ comments: needed({ type: 'array', items: { ...COMMENT, properties: { ...COMMENT.properties, body: needed({ type: 'array' }) } } }) })).toEqual(['comment.list does not declare "comments[].body" as a string'])
    expect(list({ comments: needed({ type: 'array', items: { ...COMMENT, type: 'array' } }) })).toEqual(['comment.list does not declare a comment as an object'])
    expect(list({ anchor: needed({ type: 'json' }) })).toEqual([])
  })

  it('takes what a kit has of its own in that kit alone, and only while it has it', () => {
    for (const kit of Object.keys(COMMENT_OWN)) {
      const commands = withOwn(kit)
      const verdict = commentVerdict(kit, commands, { published: true, todo: [] })
      // What is to go again has the day it was allowed, and stays in sight.
      expect(verdict.status, kit).toBe(DATED.includes(kit) ? 'info' : 'pass')
      expect(verdict.messages.map((message) => message.match(/ since (\d{4}-\d\d-\d\d): /)?.[1]), kit).toEqual(COMMENT_OWN[kit].filter((own) => own.since).map((own) => own.since))
      expect(commentProblems('sample', commands), kit).not.toEqual([])
      const stale = commentVerdict(kit, right(), { published: true, todo: [] })
      expect(stale.status, kit).toBe('fail')
      for (const own of COMMENT_OWN[kit]) {
        expect(own.why, kit).toBeTruthy()
        expect(stale.messages.filter((message) => message.startsWith(`has no longer what COMMENT_OWN lists of ${own.command}: take "${own.params[0]}"`)), kit).toHaveLength(1)
      }
      // Said also while the kit is on the list and something else differs.
      const both = commentVerdict(kit, right().slice(0, -1), { published: true, todo: [kit] })
      expect(both.status, kit).toBe('fail')
      expect(both.messages, kit).toEqual(expect.arrayContaining(['comment.delete is not offered to an agent', stale.messages[0]]))
      expect(commentVerdict(kit, right().slice(0, -1), { todo: [kit] }).status, kit).toBe('warn')
    }
    // A markup may keep its look in PDF's comment commands for now, and nothing of where it is.
    expect(DATED).toEqual(['pdf'])
    const place = right()
    place.find((command) => command.id === 'comment.add').schema.quads = { type: 'array' }
    expect(commentProblems('pdf', place)).toEqual(['comment.add takes "quads", which its one form does not have'])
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

const CONTRACT = '#[test]\nfn comments() {\n    kition_headless::comments_ready::check(MANIFEST, repo, headless, comments).unwrap();\n}\n'

/** A kit repository in a temporary folder: kit.json, the command list, and the kit's test of its comments. */
function repository(commands, { agentCommands, manifest = {}, test = CONTRACT } = {}) {
  const dir = folder()
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ id: 'kit.sample', common: '1.0', exports: [], ...manifest }))
  fs.writeFileSync(path.join(dir, 'commands.json'), JSON.stringify(agentCommands ? { commands, agentCommands } : commands))
  fs.mkdirSync(path.join(dir, 'bindings/headless/tests'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'bindings/headless/tests/comments.rs'), test)
  return dir
}

/** A built engine in the repository, whose `agentCommands()` is `body`. */
function engine(dir, commands, body) {
  const built = path.join(dir, 'web/public/engine')
  fs.mkdirSync(built, { recursive: true })
  fs.writeFileSync(path.join(built, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(built, 'engine.js'), `export class Doc {\n  static create() { return new Doc() }\n  commands() { return ${JSON.stringify(JSON.stringify(commands))} }\n  agentCommands() { ${body} }\n}\n`)
}
const ENGINE = { engine: { module: 'engine', class: 'Doc', runtime: 'ts-worker' } }

describe('check-common --repo (CM-C2a)', () => {
  const rule = async (dir, options = { commands: path.join(dir, 'commands.json') }) => (await checkCommon(dir, options)).rules.find((entry) => entry.rule === 'CM-C2a')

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

  it('asks nothing of a kit without comments, and is asked of one that has them on either side', async () => {
    expect((await rule(repository([], { test: '' }))).status).toBe('n/a')
    // An agent's commands the editor does not list, and comments the kit keeps without a command.
    expect(await rule(repository([], { agentCommands: right().slice(0, -1) }))).toMatchObject({ status: 'fail', messages: ['comment.delete is not offered to an agent'] })
    expect((await rule(repository([], { manifest: { collaboration: { comments: { home: ['.sample'] } } } }))).status).toBe('fail')
  })

  it('takes no exemption', async () => {
    const wrong = right().filter((command) => command.id !== 'comment.delete')
    for (const excepted of ['CM-C', 'CM-C2', 'CM-C2a']) {
      const exempt = repository(wrong, { manifest: { commonExempt: [{ rule: excepted, reason: 'the kit has comments of its own' }] } })
      expect((await rule(exempt)).status, excepted).toBe('fail')
    }
  })

  it('asks for the contract test of a kit that is off the list', async () => {
    const asked = { status: 'fail', messages: ['no test of the kit runs the contract of the comment commands (kition_headless::comments_ready::check)'] }
    expect(await rule(repository(right(), { test: '' }))).toMatchObject(asked)
    expect(await rule(repository(right(), { test: CONTRACT.replaceAll(/^/gm, '// ') }))).toMatchObject(asked)
    // One still on the list is told, beside what it has to change.
    const listed = await rule(repository(right().slice(0, -1), { manifest: { id: `kit.${COMMENT_TODO[0]}` }, test: '' }))
    expect(listed).toMatchObject({ status: 'warn', messages: ['comment.delete is not offered to an agent', ...asked.messages] })
  })

  it('fails on an engine whose list for an agent does not load', async () => {
    const dir = repository(right(), { manifest: ENGINE })
    engine(dir, right(), `return ${JSON.stringify(JSON.stringify(right()))}`)
    expect(await rule(dir, {})).toMatchObject({ status: 'pass' })
    const broken = (manifest, commands = right()) => {
      const repo = repository(commands, { manifest: { ...ENGINE, ...manifest } })
      engine(repo, commands, "throw new Error('no agent face')")
      return repo
    }
    const kept = { collaboration: { comments: { home: ['.sample'] } } }
    const failure = { status: 'fail', messages: ["the engine in web/public/engine does not list an agent's commands: no agent face"] }
    expect(await rule(broken(kept), {})).toMatchObject(failure)
    const given = broken({})
    expect(await rule(given, { module: path.join(given, 'web/public/engine') })).toMatchObject(failure)
    expect((await rule(broken({ ...kept, id: `kit.${COMMENT_TODO[0]}` }), {})).status).toBe('warn')
    // The editor's list has them, or the kit keeps them without a command; one with neither is not
    // known to have any.
    expect(await rule(broken({}), {})).toMatchObject(failure)
    expect(await rule(broken(kept, []), {})).toMatchObject(failure)
    expect((await rule(broken({}, []), {})).status).toBe('unchecked')
    // The rules of the editor's own list are checked all the same.
    const half = broken({}, right().filter((command) => command.id === 'comment.add'))
    const { rules } = await checkCommon(half, {})
    expect(rules.find((entry) => entry.rule === 'CM-C2')).toMatchObject({ status: 'fail' })
    // A build that does not load says nothing against the next one, which does.
    const rebuilt = repository(right(), { manifest: { ...ENGINE, ...kept } })
    engine(rebuilt, right(), `return ${JSON.stringify(JSON.stringify(right()))}`)
    fs.renameSync(path.join(rebuilt, 'web/public'), path.join(rebuilt, 'web/dist'))
    engine(rebuilt, right(), '')
    fs.writeFileSync(path.join(rebuilt, 'web/public/engine/engine.js'), "throw new Error('half a build')\n")
    expect((await rule(rebuilt, {})).status).toBe('pass')
    // Without an engine there is nothing to read yet.
    expect((await rule(repository(right(), { manifest: ENGINE }), {})).status).toBe('unchecked')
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
