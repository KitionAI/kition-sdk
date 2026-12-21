/**
 * The viewer example's assistant. It answers a question about the open document from what the
 * viewer's agent port lets it read, including the kit's declared reading commands. It cannot change the
 * document, and says so when asked to.
 *
 * `createAssistant()` picks one of two:
 *
 * - **Mock AI** (the default): no key, no network, no model. It reads the document with
 *   `<prefix>_inspect` and answers with the passages that share the question's words, or with an
 *   outline when the question asks what the document is about. A request to change the document
 *   is passed on as `<prefix>_run`, so the person sees the viewer refuse it.
 * - **A model** behind an OpenAI-compatible chat-completions endpoint, when VIEWER_AI_URL (the
 *   endpoint, such as https://api.openai.com/v1/chat/completions), VIEWER_AI_KEY and
 *   VIEWER_AI_MODEL are set: a short tool loop over `fetch`, offering the model only the read
 *   tools. This is the one seam where your own model goes.
 *
 * `document` is an MCP client of the open viewer (`tools()`, `call(name, args)`), as
 * examples/agent-mcp/mcp-client.mjs's `connectHttp` gives over the relay.
 */

/** Reads available on every version of the viewer's port. */
const READ_TOOLS = /_(inspect|query|check)$/

/** The tool's text, images left out, at most `limit` characters. */
function toolText(result, limit = 24_000) {
  const text = (result?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n')
  return text.length > limit ? `${text.slice(0, limit)}\n…(cut at ${limit} characters)` : text
}

const prefixOf = async (document) => {
  const tools = await document.tools()
  const inspect = tools.find((tool) => tool.name.endsWith('_inspect'))
  if (!inspect) throw new Error('the open viewer offers no inspect tool')
  return { prefix: inspect.name.slice(0, -'_inspect'.length), tools }
}

// --- Mock AI ---------------------------------------------------------------------------------------

const STOP = new Set('the a an and or of to in on at for is are was were be been it its this that these those what which who whom how when where why does do did can could would should will with from by as about into than then there their they them you your me my we our us i please tell show give find list any all much many some document file'.split(' '))
const CHANGE = /\b(change|edit|rewrite|delete|remove|replace|rename|fix|add|insert|update|translate|correct|format)\b/i
const OVERVIEW = /\b(about|summar|overview|outline|gist|what is (this|it)|what's (this|it))/i

/** Every string in the inspected document, in order, as passages a person can read. */
export function passagesOf(value) {
  const found = []
  const walk = (node, key) => {
    if (typeof node === 'string') {
      // Ids, kinds and styles are not what a person reads.
      if (/^(id|ids|type|kind|\$type|name|style|font|color|fill|path|format|mime|lang|ref|href|src|anchor|version|numFmt|numberFormat)$/i.test(key ?? '')) return
      for (const piece of node.split(/\n+/)) {
        const text = piece.replace(/\s+/g, ' ').trim()
        // Words a person wrote: not ids, colors, cell ranges, hashes, or single tokens.
        if (text.length >= 3 && !/^Click to (edit|add)\b/.test(text) && /\p{L}/u.test(text) && /\s/.test(text) && !OBJECT_ID.test(text) && !/^#[0-9a-f]{3,8}$/i.test(text) && !found.includes(text)) found.push(text.replace(/^[#>*\-\s]+|\*\*/g, '').trim() || text)
      }
    } else if (Array.isArray(node)) node.forEach((item) => walk(item, key))
    else if (node && typeof node === 'object') for (const [name, item] of Object.entries(node)) walk(item, name)
  }
  walk(value, null)
  return found
}

/**
 * An object id the object model answers with (`section:1`, `page:p4`, a minted id in 22 base-62
 * digits, or a hyphenated UUID: the kits this example fetches, `fetch-kits.mjs`, may be builds
 * that minted ids in that form), worth reading next.
 */
const OBJECT_ID = /^([a-z][\w-]*:[\w.!:-]+|[0-9A-Za-z]{22}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

/**
 * What a person can read of the document: the strings of `<prefix>_inspect` and, when the kit
 * has an object model, of `<prefix>_query`, following the object ids it answers, breadth first,
 * up to `maxObjects`.
 */
export async function readDocument(document, { prefix, tools, path, maxObjects = 400 }) {
  const used = []
  const inspected = await document.call(`${prefix}_inspect`, { path, preview: false })
  used.push({ tool: `${prefix}_inspect`, error: inspected.structuredContent?.error?.code ?? null })
  if (inspected.isError) return { used, error: toolText(inspected, 400), passages: [], summary: '' }
  const read = inspected.structuredContent?.document ?? {}
  const values = [read.details ?? read]
  if (tools.some((tool) => tool.name === `${prefix}_query`)) {
    const seen = new Set()
    let next = ['root']
    while (next.length && seen.size < maxObjects) {
      const batch = next.filter((id) => !seen.has(id)).slice(0, Math.min(100, maxObjects - seen.size))
      if (!batch.length) break
      for (const id of batch) seen.add(id)
      const queried = await document.call(`${prefix}_query`, { path, objects: batch, limit: batch.length })
      used.push({ tool: `${prefix}_query`, error: queried.structuredContent?.error?.code ?? null })
      if (queried.isError) break
      const objects = queried.structuredContent?.objects ?? []
      values.push(...objects.map((object) => object.fields))
      next = []
      const collect = (node) => {
        if (typeof node === 'string') {
          if (OBJECT_ID.test(node) && !seen.has(node)) next.push(node)
        } else if (Array.isArray(node)) node.forEach(collect)
        else if (node && typeof node === 'object') Object.values(node).forEach(collect)
      }
      objects.forEach((object) => collect(object.fields))
    }
  }
  return { used, error: null, passages: passagesOf(values), facts: factsOf(read.details ?? {}), summary: typeof read.summary === 'string' ? read.summary.trim() : '' }
}

/** What `<prefix>_inspect` counts: pages, words, sheets, slides, headings, tables (`3 pages`). */
export function factsOf(details) {
  const facts = []
  for (const key of ['pages', 'slides', 'sheets', 'words', 'headings', 'tables', 'formFields']) {
    const value = details[key]
    const count = typeof value === 'number' ? value : Array.isArray(value) ? value.length : null
    if (count === null) continue
    const noun = key === 'formFields' ? 'form fields' : key
    facts.push(`${count} ${count === 1 ? noun.replace(/s$/, '') : noun}`)
  }
  return facts
}

const wordsOf = (text) => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.-]*/gu) ?? []).map((word) => word.replace(/[.'-]+$/, '')).filter((word) => word.length > 1 && !STOP.has(word))

/** The passages that share most of the question's words, best first. */
export function matchingPassages(question, passages, limit = 3) {
  const asked = new Set(wordsOf(question))
  if (!asked.size) return []
  return passages
    .map((text, index) => {
      const words = new Set(wordsOf(text))
      let score = 0
      for (const word of asked) if (words.has(word) || [...words].some((other) => other.length > 3 && word.length > 3 && (other.startsWith(word) || word.startsWith(other)))) score += 1
      return { text, index, score }
    })
    .filter((passage) => passage.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((passage) => passage.text)
}

/** The tools used, each once, with the first error each answered. */
const unique = (used) => [...new Map(used.map((entry) => [entry.tool, entry])).values()]

/** The Mock AI: rules over what the port really reads; no model. */
export function mockAssistant() {
  return {
    name: 'Mock AI',
    mock: true,
    async answer({ question, document, path }) {
      const used = []
      const { prefix, tools } = await prefixOf(document)
      if (CHANGE.test(question)) {
        // Asked to change the document: pass it on, so the viewer's refusal shows.
        const result = await document.call(`${prefix}_run`, { path, steps: [{ command: 'edit.delete' }] })
        const code = result.structuredContent?.error?.code ?? null
        used.push({ tool: `${prefix}_run`, error: code })
        return {
          by: this.name,
          mock: true,
          tools: used,
          answer: code === 'read-only' ? `I can't change ${path}: it is open read-only here, and the viewer refused the change (read-only). I can read it and answer questions about it.` : `I tried to change ${path}, and the viewer answered: ${toolText(result, 400)}`,
        }
      }
      const read = await readDocument(document, { prefix, tools, path })
      used.push(...read.used)
      if (read.error) return { by: this.name, mock: true, tools: used, answer: `I could not read ${path}: ${read.error}` }
      const { passages, facts } = read
      const counted = facts.length ? `${path} has ${facts.join(', ')}.` : ''
      if (OVERVIEW.test(question) || !wordsOf(question).length) {
        const outline = passages.slice(0, 5).map((text) => `- ${text.length > 160 ? `${text.slice(0, 157)}…` : text}`)
        return { by: this.name, mock: true, tools: unique(used), answer: [counted, outline.length ? 'It begins with:' : `I found no text in it I can read.`, ...outline].filter(Boolean).join('\n') }
      }
      if (/\bhow many\b/i.test(question) && facts.length) return { by: this.name, mock: true, tools: unique(used), answer: counted }
      const found = matchingPassages(question, passages)
      if (!found.length) return { by: this.name, mock: true, tools: unique(used), answer: `I read ${path} but found nothing about that in it.` }
      return { by: this.name, mock: true, tools: unique(used), answer: [`From ${path}:`, ...found.map((text) => `- ${text}`)].join('\n') }
    },
  }
}

// --- A model behind an OpenAI-compatible endpoint ---------------------------------------------------

/**
 * A short tool loop: the model sees the question and the read tools, calls them through the open
 * viewer, and answers. `fetch` is the global one unless given (the tests give a fake server's).
 */
export function modelAssistant({ url, key, model, fetch: call = fetch, rounds = 6 }) {
  return {
    name: model,
    mock: false,
    async answer({ question, document, path }) {
      const used = []
      const { tools } = await prefixOf(document)
      const readsCommands = tools.some((tool) => tool.name.endsWith('_run') && tool.annotations?.readOnlyHint === true)
      const offered = tools.filter((tool) => (READ_TOOLS.test(tool.name) || (readsCommands && /_(commands|run)$/.test(tool.name))) && tool.annotations?.readOnlyHint !== false)
      const messages = [
        { role: 'system', content: `You answer questions about the file ${path}, open read-only in the person's viewer. Read it with the tools, then answer briefly from what it holds. ${readsCommands ? 'Find reading commands with the commands tool and use the run tool for details such as page text or cell values.' : ''}` },
        { role: 'user', content: question },
      ]
      for (let round = 0; round < rounds; round += 1) {
        const response = await call(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, messages, tools: offered.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })) }),
        })
        if (!response.ok) throw new Error(`the model's endpoint answered ${response.status}`)
        const message = (await response.json()).choices?.[0]?.message
        if (!message) throw new Error('the model answered no message')
        messages.push(message)
        const calls = message.tool_calls ?? []
        if (!calls.length) return { by: this.name, mock: false, tools: used, answer: String(message.content ?? '') }
        for (const toolCall of calls) {
          const name = toolCall.function?.name
          let content
          if (!offered.some((tool) => tool.name === name)) content = `${name} is not offered here: only the read tools are.`
          else {
            const args = JSON.parse(toolCall.function.arguments || '{}')
            const result = await document.call(name, { ...args, path })
            used.push({ tool: name, error: result.structuredContent?.error?.code ?? null })
            content = toolText(result)
          }
          messages.push({ role: 'tool', tool_call_id: toolCall.id, content })
        }
      }
      return { by: this.name, mock: false, tools: used, answer: 'I could not finish reading the document in time.' }
    },
  }
}

/** The model the environment names, or the Mock AI. */
export function createAssistant(env = process.env) {
  const { VIEWER_AI_URL: url, VIEWER_AI_KEY: key, VIEWER_AI_MODEL: model } = env
  return url && key && model ? modelAssistant({ url, key, model }) : mockAssistant()
}
