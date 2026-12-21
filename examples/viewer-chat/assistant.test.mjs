// The viewer example's assistant without a browser: a fake open document (the tools a viewer's
// agent port answers) and, for the model, a fake chat-completions server on loopback. No real model.
import http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistant, matchingPassages, mockAssistant, modelAssistant, passagesOf, readDocument } from './assistant.mjs'

const BODY = '# Release plan\n\n1. Feature freeze on 26 January.\n2. Two weeks of beta.\n\n- [ ] Support team trained on deposits\n'

/** A viewer's agent port, as the relay answers it: reads work, every write is refused read-only. */
function fakeDocument() {
  const calls = []
  const tools = ['note_inspect', 'note_commands', 'note_run', 'note_query', 'note_batch', 'note_check', 'note_draft_ready'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    annotations: { readOnlyHint: !/_(run|batch)$/.test(name) },
  }))
  return {
    calls,
    tools: async () => tools,
    call: async (name, args) => {
      calls.push({ name, args })
      if (/_(run|batch)$/.test(name)) return { isError: true, content: [{ type: 'text', text: 'read-only' }], structuredContent: { error: { code: 'read-only', message: 'the document is open read-only here' } } }
      if (name === 'note_inspect') return { isError: false, content: [{ type: 'text', text: 'Opened' }], structuredContent: { document: { summary: '970 × 1291', details: { pages: 1, words: 14, heading: 'Release plan' } } } }
      if (name === 'note_query') return { isError: false, content: [{ type: 'text', text: BODY }], structuredContent: { objects: [{ id: 'note', type: 'Note', fields: { body: BODY } }] } }
      return { isError: false, content: [{ type: 'text', text: '{}' }], structuredContent: {} }
    },
  }
}

const servers = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve))
})

/** A chat-completions endpoint that asks for note_inspect, then answers from the tool's text. */
async function fakeModel() {
  const requests = []
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push({ body, authorization: request.headers.authorization })
    const tool = body.messages.find((message) => message.role === 'tool' && message.tool_call_id === 'c2')
    const message = tool
      ? { role: 'assistant', content: `From the document: ${/Feature freeze on [^.]+/.exec(tool.content)?.[0] ?? 'nothing'}` }
      : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'note_run', arguments: '{"steps":[{"command":"edit.delete"}]}' } }, { id: 'c2', type: 'function', function: { name: 'note_query', arguments: '{}' } }] }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message }] }))
  })
  servers.push(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, requests }
}

describe('reading a document', () => {
  it('follows the ids the object model mints, not a hyphenated UUID', async () => {
    const compact = '02ySyoOnP98hlh7rXjzBar'
    const hyphenated = '0193a5c4-0000-7000-8000-0000000000b1'
    const queried = []
    const document = {
      call: async (name, args) => {
        if (name === 'note_inspect') return { isError: false, content: [], structuredContent: { document: { summary: '', details: {} } } }
        queried.push(...args.objects)
        const objects = args.objects.map((id) => ({ id, type: 'Page', fields: id === 'root' ? { pages: [compact, hyphenated] } : {} }))
        return { isError: false, content: [], structuredContent: { objects } }
      },
    }
    await readDocument(document, { prefix: 'note', tools: [{ name: 'note_query' }], path: 'a.md' })
    expect(queried).toEqual(['root', compact])
  })
})

describe('the Mock AI', () => {
  it('is the assistant without a configured model, and says it is a mock', () => {
    expect(createAssistant({})).toMatchObject({ name: 'Mock AI', mock: true })
    expect(createAssistant({ VIEWER_AI_URL: 'http://x', VIEWER_AI_KEY: 'k' })).toMatchObject({ mock: true })
    expect(createAssistant({ VIEWER_AI_URL: 'http://x', VIEWER_AI_KEY: 'k', VIEWER_AI_MODEL: 'm' })).toMatchObject({ name: 'm', mock: false })
  })

  it('reads what a person reads, not ids, colours or kinds', () => {
    expect(passagesOf({ id: 'note:1', type: 'Note', color: '#FFD100', body: 'Feature freeze on 26 January.\nscope', items: ['section:1', 'Two weeks of beta'] })).toEqual(['Feature freeze on 26 January.', 'Two weeks of beta'])
    expect(matchingPassages('When is the feature freeze?', ['Two weeks of beta', 'Feature freeze on 26 January.'])).toEqual(['Feature freeze on 26 January.'])
  })

  it('answers from the passages that share the question’s words, and counts from the inspected details', async () => {
    const document = fakeDocument()
    const answer = await mockAssistant().answer({ question: 'When is the feature freeze?', document, path: 'Plan.md' })
    expect(answer.answer).toContain('Feature freeze on 26 January.')
    expect(answer.tools.map((tool) => tool.tool)).toEqual(['note_inspect', 'note_query'])
    expect(document.calls.every((call) => call.args.path === 'Plan.md')).toBe(true)
    expect((await mockAssistant().answer({ question: 'How many pages does it have?', document, path: 'Plan.md' })).answer).toBe('Plan.md has 1 page, 14 words.')
    expect((await mockAssistant().answer({ question: 'What is this document about?', document, path: 'Plan.md' })).answer).toContain('Release plan')
  })

  it('passes a change request on, and reports the viewer’s refusal', async () => {
    const document = fakeDocument()
    const answer = await mockAssistant().answer({ question: 'Please delete the first paragraph.', document, path: 'Plan.md' })
    expect(answer.tools).toEqual([{ tool: 'note_run', error: 'read-only' }])
    expect(answer.answer).toContain('read-only')
  })
})

describe('a model behind an OpenAI-compatible endpoint (a fake one)', () => {
  it('offers catalogue discovery and reads a cell when the port advertises a read-only run', async () => {
    const tools = ['sheet_inspect', 'sheet_commands', 'sheet_run'].map((name) => ({ name, annotations: { readOnlyHint: true } }))
    const document = {
      tools: async () => tools,
      call: vi.fn(async (name) => ({ content: [{ type: 'text', text: name === 'sheet_commands' ? 'cell.get' : 'Invoice 418' }] })),
    }
    const fetch = async (_url, request) => {
      const { messages, tools: offered } = JSON.parse(request.body)
      expect(offered.map((tool) => tool.function.name)).toEqual(tools.map((tool) => tool.name))
      const last = messages.at(-1)
      const command = last.content === 'cell.get'
      const message = last.content === 'Invoice 418' ? { content: last.content } : { tool_calls: [{
        id: command ? 'read' : 'discover',
        function: { name: command ? 'sheet_run' : 'sheet_commands', arguments: JSON.stringify(command ? { steps: [{ command: 'cell.get', params: { cell: 'F3' } }] } : { query: 'cell' }) },
      }] }
      return { ok: true, json: async () => ({ choices: [{ message }] }) }
    }
    const answer = await modelAssistant({ fetch, model: 'fake' }).answer({ question: 'Which invoice?', document, path: 'Invoice.xlsx' })
    expect(answer.answer).toBe('Invoice 418')
    expect(document.call).toHaveBeenCalledWith('sheet_run', { path: 'Invoice.xlsx', steps: [{ command: 'cell.get', params: { cell: 'F3' } }] })
  })

  it('offers only the read tools, refuses the others itself, and answers from what the tools read', async () => {
    const model = await fakeModel()
    const document = fakeDocument()
    const answer = await modelAssistant({ url: model.url, key: 'test-key', model: 'fake-model' }).answer({ question: 'When is the feature freeze?', document, path: 'Plan.md' })
    expect(answer).toMatchObject({ by: 'fake-model', mock: false, answer: 'From the document: Feature freeze on 26 January' })
    const offered = model.requests[0].body.tools.map((tool) => tool.function.name)
    expect(offered).toEqual(['note_inspect', 'note_query', 'note_check'])
    expect(model.requests[0].authorization).toBe('Bearer test-key')
    // The write the model asked for never reached the viewer; the read did.
    expect(document.calls.map((call) => call.name)).toEqual(['note_query'])
    const refused = model.requests[1].body.messages.find((message) => message.tool_call_id === 'c1')
    expect(refused.content).toContain('not offered')
  })
})
