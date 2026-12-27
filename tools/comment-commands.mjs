// The one form of the seven comment commands an agent is offered in every kit (KitCommon CM-C2a,
// docs/platform/sets/common.md), and what in a kit's catalogue differs from it. check-common.mjs
// reads this for one kit repository (the rule CM-C2a) and, with --published, for the kit packages
// kition-sdk registers.
//
// Only the agent's side is compared: the catalogue an agent reads, less what `kit.json`
// `agent.editorOnly` and Kition keep for a person (writing-format.mjs `agentCatalogue`). The
// editor's own calls to its engine have the kit's forms.

/**
 * The seven commands: the parameters an agent is offered, required and not, and the answer:
 * `threads` is `{ threads: [...] }`, `id` is `{ id }`, `empty` is `{}`.
 */
export const COMMENT_COMMANDS = {
  'comment.list': { required: [], optional: ['resolved', 'author'], answer: 'threads' },
  'comment.add': { required: ['anchor', 'body'], optional: ['mentions'], answer: 'id' },
  'comment.reply': { required: ['id', 'body'], optional: ['mentions'], answer: 'id' },
  'comment.edit': { required: ['id', 'body'], optional: ['mentions'], answer: 'empty' },
  'comment.resolve': { required: ['id'], optional: ['resolved'], answer: 'empty' },
  'comment.move': { required: ['id', 'anchor'], optional: [], answer: 'empty' },
  'comment.delete': { required: ['id'], optional: [], answer: 'empty' },
}

/** The type of each of their parameters. An anchor's members are the kit's own. */
const PARAMETER_TYPES = { id: 'string', body: 'string', author: 'string', resolved: 'boolean', mentions: 'array', anchor: 'object' }

/** A thread and a comment as `comment.list` answers them: the type of each member, and those always there. */
const THREAD = { types: { id: 'string', anchor: 'object', resolved: 'boolean', orphaned: 'boolean', comments: 'array' }, required: ['id', 'anchor', 'resolved', 'comments'] }
const COMMENT = { types: { id: 'string', author: 'string', name: 'string', body: 'string', created: 'string', mentions: 'array' }, required: ['id', 'author', 'body'] }

/**
 * The parameters a kit has beside them, each with why. `comment.list` may take one filter by the
 * kit's own kind of place. `since` dates one that is to go again, which `--published` keeps in sight.
 * One a kit no longer has is a finding: it leaves this list.
 */
export const COMMENT_OWN = {
  cad: [{ command: 'comment.list', params: ['space'], why: 'the threads of one space' }],
  design: [{ command: 'comment.list', params: ['page'], why: 'the threads of one page' }],
  doc: [{ command: 'comment.add', params: ['suggest'], why: 'the tracked change the thread proposes, which only a text document has' }],
  film: [{ command: 'comment.list', params: ['sequence'], why: 'the threads of one sequence' }],
  motion: [{ command: 'comment.list', params: ['comp'], why: 'the threads of one composition' }],
  pdf: [
    { command: 'comment.list', params: ['page'], why: 'the threads of one page' },
    { command: 'comment.add', params: ['color', 'fill', 'opacity', 'strokeWidth', 'endings', 'icon', 'fontSize'], why: 'the look of a markup, until markup has a command of its own', since: '2026-12-26' },
    { command: 'comment.edit', params: ['color', 'fill', 'opacity', 'strokeWidth'], why: 'the look of a markup, until markup has a command of its own', since: '2026-12-26' },
  ],
}

/**
 * The kits whose packages do not have the one form yet. What is wrong in one of them is a warning;
 * in any other it is a failure. A kit leaves the list in the change that registers a package of it
 * that has the form (`packages/script/kits/<kit>.ts`): `--published` fails while one that is right is
 * still listed. The page's "Departures today" says what each does instead.
 */
export const COMMENT_TODO = ['board', 'cad', 'design', 'doc', 'film', 'html', 'layout', 'motion', 'note', 'pdf', 'photo', 'scene', 'sheet', 'slide', 'table', 'vector']

/** What an answer of each kind declares, as the messages say it. */
const ANSWERS = { threads: '{ threads: [...] }', id: '{ id }', empty: '{}' }

const names = (list) => list.map((name) => `"${name}"`).join(', ')
const keys = (node) => Object.keys(node?.properties ?? {})
const lacking = (node, wanted) => wanted.filter((name) => node?.properties?.[name]?.required !== true)
const article = (word) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`

/** The shared types whose name alone says what a value is. */
const SHARED = { 'kdm.CommentAnchor': 'object', 'kdm.CommentMentions': 'array' }

/** Whether `node` is declared as a value of `type`; an object of the kit's own may be `json` or one of several forms. */
const isOf = (node, type) => node?.type === type || SHARED[node?.['x-khp-type']] === type || (type === 'object' && (node?.type === 'json' || (node?.type === undefined && Array.isArray(node?.oneOf ?? node?.anyOf))))

/** The members of `node` that are declared as another type than `types` has, each as `name: a string`. */
const mistyped = (node, types, prefix = '') =>
  Object.entries(types)
    .filter(([name, type]) => node?.properties?.[name] && !isOf(node.properties[name], type))
    .map(([name, type]) => `"${prefix}${name}" as ${article(type)}`)

/** What is wrong with the answer `command` declares, or null. */
function answerProblem(command, kind) {
  const answer = command.outputSchema
  if (answer === undefined || answer === null) return `does not say what it answers: declare ${ANSWERS[kind]}`
  if (answer.type !== 'object') return `answers ${answer.type === 'array' ? 'a bare list' : `a value of the type "${answer.type}"`}, not ${ANSWERS[kind]}`
  const wanted = kind === 'empty' ? [] : [kind]
  const other = keys(answer).filter((name) => !wanted.includes(name))
  if (other.length) return `answers ${names(other)} too: it answers ${ANSWERS[kind]} and nothing else`
  if (lacking(answer, wanted).length) return `does not declare "${kind}" as required in its answer`
  if (answer.additionalProperties !== false) return `leaves its answer open (additionalProperties): it answers ${ANSWERS[kind]} and nothing else`
  const wrong = mistyped(answer, { id: 'string', threads: 'array' })
  if (wrong.length) return `does not declare ${wrong.join(', ')} in its answer`
  if (kind !== 'threads') return null
  const thread = answer.properties.threads.items
  const comment = thread?.properties?.comments?.items
  const missing = [...lacking(thread, THREAD.required), ...lacking(comment, COMMENT.required).map((name) => `comments[].${name}`)]
  if (missing.length) return `does not declare ${names(missing)} of a thread as required`
  const otherTypes = [...(isOf(thread, 'object') ? [] : ['a thread as an object']), ...mistyped(thread, THREAD.types), ...(isOf(comment, 'object') ? [] : ['a comment as an object']), ...mistyped(comment, COMMENT.types, 'comments[].')]
  return otherTypes.length ? `does not declare ${otherTypes.join(', ')}` : null
}

/** The parameters `COMMENT_OWN` lists for `command` of `kit`. */
const ownOf = (kit, id) => (COMMENT_OWN[kit] ?? []).filter((own) => own.command === id).flatMap((own) => own.params)

/**
 * What in `commands` (the catalogue an agent of the kit is offered) is not the one form: a line for
 * each difference.
 */
export function commentProblems(kit, commands) {
  const problems = []
  for (const [id, form] of Object.entries(COMMENT_COMMANDS)) {
    const command = commands.find((candidate) => candidate.id === id)
    if (!command) {
      problems.push(`${id} is not offered to an agent`)
      continue
    }
    const schema = command.schema ?? {}
    const own = ownOf(kit, id)
    const taken = Object.keys(schema)
    const missing = [...form.required, ...form.optional].filter((name) => !taken.includes(name))
    const other = taken.filter((name) => ![...form.required, ...form.optional, ...own].includes(name))
    const loose = form.required.filter((name) => taken.includes(name) && schema[name]?.required !== true)
    const strict = [...form.optional, ...own].filter((name) => schema[name]?.required === true)
    if (missing.length) problems.push(`${id} takes no ${names(missing)}`)
    if (other.length) problems.push(`${id} takes ${names(other)}, which its one form does not have`)
    if (loose.length) problems.push(`${id} does not require ${names(loose)}`)
    if (strict.length) problems.push(`${id} requires ${names(strict)}, which may be left out`)
    for (const name of [...form.required, ...form.optional]) {
      if (!schema[name] || isOf(schema[name], PARAMETER_TYPES[name])) continue
      problems.push(`${id} takes ${/^[aeiou]/.test(name) ? 'an' : 'a'} "${name}" that is not ${article(PARAMETER_TYPES[name])}${name === 'id' ? ': it is "thread:…" or "comment:…"' : ''}`)
    }
    if (command.openParams === true) problems.push(`${id} takes any parameter (openParams): it refuses one it does not have`)
    const answer = answerProblem(command, form.answer)
    if (answer) problems.push(`${id} ${answer}`)
  }
  return problems
}

/** What `COMMENT_OWN` lists for `kit` that its catalogue does not have. */
function unusedOwn(kit, commands) {
  return (COMMENT_OWN[kit] ?? []).flatMap((own) => {
    const schema = commands.find((candidate) => candidate.id === own.command)?.schema ?? {}
    const gone = own.params.filter((name) => !Object.hasOwn(schema, name))
    return gone.length ? [`has no longer what COMMENT_OWN lists of ${own.command}: take ${names(gone)} off it in tools/comment-commands.mjs of kition-sdk`] : []
  })
}

/**
 * The verdict on a kit's catalogue: `{ status, messages }`, `status` as check-common.mjs has it.
 * `published`: it is the package kition-sdk registers, whose lists here are then out of date when
 * they say otherwise; a kit's own repository cannot change them, so there that is information.
 */
export function commentVerdict(kit, commands, { published = false, todo = COMMENT_TODO } = {}) {
  const problems = commentProblems(kit, commands)
  const listed = todo.includes(kit)
  // A list of the SDK that is out of date is said whatever else differs: nobody looks for it later.
  const stale = unusedOwn(kit, commands)
  if (listed && !problems.length) stale.unshift('has the one form: take it off COMMENT_TODO in tools/comment-commands.mjs of kition-sdk, and out of "Departures today" in docs/platform/sets/common.md')
  const dated = published ? (COMMENT_OWN[kit] ?? []).filter((own) => own.since).map((own) => `has ${names(own.params)} of ${own.command} since ${own.since}: ${own.why}`) : []
  const status = (problems.length && !listed) || (stale.length && published) ? 'fail' : problems.length ? 'warn' : stale.length || dated.length ? 'info' : 'pass'
  return { status, messages: [...problems, ...stale, ...dated] }
}
