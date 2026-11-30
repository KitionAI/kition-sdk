// @vitest-environment jsdom
// Commands with parameters typed `file` (KHP A28) run through the host's picker: the editor lends
// the files they read to the engine (E15) and writes the files they make (E16).
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitFileStat, KitFilesPickParams } from '@kition/kit-ui-protocol'
import { useKitEditorState, type KitEditor, type KitSession } from './editor'
import { CommandDialog } from './CommandDialog'
import { fileParams, outputsOf, pickFileParam, runWithFiles } from './fileParams'
import type { KitFilesClient } from './files'
import type { HostConnection } from './host'
import type { KitCommand } from './engine/kitModule'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let roots: Root[] = []
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
})

function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: ArrayBuffer | Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null)
const command = (id: string, schema: Record<string, unknown>): KitCommand => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu: ['Pages'], shortcut: null, schema })

const INSERT = command('page.insertFromFile', { file: { type: 'file', access: 'read', accept: ['pdf'], required: true }, at: { type: 'integer' } })
const EXTRACT = command('page.extract', { pages: { type: 'string', required: true }, out: { type: 'file', access: 'create', accept: ['pdf'] } })
const SPLIT = command('file.split', { files: { type: 'array', items: { type: 'file', access: 'read', accept: ['pdf'] }, required: true }, folder: { type: 'file', access: 'read', kind: 'folder' } })

const stat = (handle: string, name: string, rights: KitFileStat['rights'] = ['read']): KitFileStat => ({ handle, name, kind: 'file', version: 'v1', rights })

/** A host's files client the test scripts: picks answer `answers` in turn; reads answer `contents`. */
function filesClient(answers: KitFileStat[][], contents: Record<string, string> = {}) {
  const picks: KitFilesPickParams[] = []
  const written: Array<{ id: string; target?: string; folder?: string; text: string }> = []
  const released: string[] = []
  const client = {
    canPick: true,
    pick: vi.fn(async (params: KitFilesPickParams) => (picks.push(params), answers.shift() ?? [])),
    readAll: vi.fn(async (handle: string) => ({ bytes: encode(contents[handle] ?? ''), version: 'v1' })),
    release: vi.fn(async (handles: string[]) => void released.push(...handles)),
    writeOutputs: vi.fn(async (outputs: Array<{ id: string; suggestedName: string }>, take: (id: string) => Promise<Uint8Array>, options: { targets?: Record<string, string>; folder?: string } = {}) => {
      const stats: KitFileStat[] = []
      for (const output of outputs) {
        written.push({ id: output.id, ...(options.targets?.[output.id] ? { target: options.targets[output.id] } : {}), ...(options.folder ? { folder: options.folder } : {}), text: decode(await take(output.id))! })
        stats.push(stat(options.targets?.[output.id] ?? `fh_${output.id}`, output.suggestedName, ['create']))
      }
      return stats
    }),
  } as unknown as KitFilesClient
  return { client, picks, written, released }
}

/** An engine that keeps what it was lent and answers outputs by id. */
function engine() {
  const lent = new Map<string, string | null>()
  const lends: string[] = []
  return {
    lent,
    lends,
    lendHandle: vi.fn(async (handle: string, bytes: ArrayBuffer | null) => {
      lends.push(`${handle}:${bytes ? 'lent' : 'back'}`)
      lent.set(handle, decode(bytes))
    }),
    takeOutput: vi.fn(async (id: string) => encode(`bytes of ${id}`)),
  }
}

describe('fileParams', () => {
  it('reads the parameters typed file, their access, types, folders and lists', () => {
    expect(fileParams(INSERT)).toEqual([{ name: 'file', access: 'read', accept: ['pdf'], folder: false, many: false, required: true }])
    expect(fileParams(EXTRACT)).toEqual([{ name: 'out', access: 'create', accept: ['pdf'], folder: false, many: false, required: false }])
    expect(fileParams(SPLIT).map(({ name, many, folder }) => ({ name, many, folder }))).toEqual([
      { name: 'files', many: true, folder: false },
      { name: 'folder', many: false, folder: true },
    ])
    expect(fileParams(command('plain', { x: { type: 'number' } }))).toEqual([])
    expect(outputsOf('{"outputs":[{"id":"o1","suggestedName":"a.pdf"}]}')).toEqual([{ id: 'o1', suggestedName: 'a.pdf' }])
    expect(outputsOf('{"done":true}')).toEqual([])
  })

  it('asks the picker by what the parameter is: files to open, a folder, or where to save', async () => {
    const { client, picks } = filesClient([[stat('fh_a', 'a.pdf'), stat('fh_b', 'b.pdf')], [stat('fh_out', 'Out.pdf', ['create'])], []])
    expect(await pickFileParam(client, fileParams(SPLIT)[0]!, 'Split')).toMatchObject({ value: ['fh_a', 'fh_b'], label: 'a.pdf, b.pdf' })
    expect(await pickFileParam(client, fileParams(EXTRACT)[0]!, 'Extract', 'Pages 2-3.pdf')).toMatchObject({ value: 'fh_out', label: 'Out.pdf' })
    expect(await pickFileParam(client, fileParams(SPLIT)[1]!, 'Split')).toBeNull()
    expect(picks).toEqual([
      { purpose: 'Split', mode: 'open', accept: ['pdf'], multiple: true },
      { purpose: 'Extract', mode: 'save', accept: ['pdf'], suggestedName: 'Pages 2-3.pdf' },
      { purpose: 'Split', mode: 'folder', accept: [] },
    ])
  })
})

describe('runWithFiles', () => {
  it('lends what the command reads for the run, then takes it back', async () => {
    const { client } = filesClient([], { fh_a: '%PDF-a' })
    const doc = engine()
    let during: string | null | undefined
    const result = await runWithFiles(doc, client, fileParams(INSERT), { file: 'fh_a' }, async () => {
      during = doc.lent.get('fh_a')
      return '{"done":true}'
    })
    expect(result).toBe('{"done":true}')
    expect(during).toBe('%PDF-a')
    expect(doc.lends).toEqual(['fh_a:lent', 'fh_a:back'])
  })

  it('writes the outputs to the handles the command was given, the rest into its folder', async () => {
    const { client, written } = filesClient([])
    const doc = engine()
    const answer = '{"outputs":[{"id":"o1","suggestedName":"Page 1.pdf"},{"id":"o2","suggestedName":"Page 2.pdf"}]}'
    const heard = vi.fn()
    await runWithFiles(doc, client, fileParams(EXTRACT), { pages: '1-2', out: 'fh_out' }, async () => answer, heard)
    expect(written).toEqual([
      { id: 'o1', target: 'fh_out', text: 'bytes of o1' },
      { id: 'o2', text: 'bytes of o2' },
    ])
    expect(heard).toHaveBeenCalledTimes(1)
    const into = filesClient([])
    await runWithFiles(doc, into.client, fileParams(SPLIT), { files: [], folder: 'fh_dir' }, async () => answer)
    expect(into.written.map((file) => file.folder)).toEqual(['fh_dir', 'fh_dir'])
  })
})

describe('a command with a file parameter in the editor', () => {
  function editorWith(files: KitFilesClient, commands: KitCommand[]) {
    const doc = engine()
    const run = vi.fn(async (id: string, params: Record<string, unknown>) => JSON.stringify({ id, params, lent: doc.lent.get(String(params.file)) ?? null }))
    const session = { doc: { ...doc, commands: async () => commands, disabledCommands: async () => [] }, change: { revision: 0 }, run } as unknown as KitSession<unknown>
    const host = { ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined), kitFiles: files } as unknown as HostConnection
    const state: { editor: KitEditor | null } = { editor: null }
    function Probe() {
      state.editor = useKitEditorState(session, host, (key) => key, 'k')
      return null
    }
    render(<Probe />)
    return { state, run, doc }
  }

  it('opens the picker at once when files are all it needs, lends the file, and releases it after', async () => {
    const { client, picks, released } = filesClient([[stat('fh_a', 'a.pdf')]], { fh_a: '%PDF-a' })
    const { state, run, doc } = editorWith(client, [INSERT])
    await act(async () => undefined)
    let answer: string | null = null
    await act(async () => void (answer = await state.editor!.run('page.insertFromFile')))
    expect(picks).toEqual([{ purpose: 'page.insertFromFile', mode: 'open', accept: ['pdf'] }])
    expect(run).toHaveBeenCalledWith('page.insertFromFile', { file: 'fh_a' })
    expect(JSON.parse(answer!).lent).toBe('%PDF-a')
    expect(doc.lends).toEqual(['fh_a:lent', 'fh_a:back'])
    expect(released).toEqual(['fh_a'])
    expect(state.editor!.dialog).toBeNull()
  })

  it('runs nothing when the person cancels the picker, and asks for other values in the dialog', async () => {
    const { client } = filesClient([[]])
    const { state, run } = editorWith(client, [INSERT, EXTRACT])
    await act(async () => undefined)
    await act(async () => void (await state.editor!.run('page.insertFromFile')))
    expect(run).not.toHaveBeenCalled()
    await act(async () => void (await state.editor!.run('page.extract')))
    expect(state.editor!.dialog?.command.id).toBe('page.extract')
  })
})

describe('CommandDialog file fields', () => {
  it('chooses through the picker, shows the names, and sends the handles', async () => {
    const onRun = vi.fn()
    const pickFile = vi.fn(async () => ({ value: 'fh_a', label: 'a.pdf', stats: [stat('fh_a', 'a.pdf')] }))
    render(<CommandDialog command={INSERT} onRun={onRun} onClose={() => undefined} labels={{ run: 'Run', cancel: 'Cancel', required: 'required', chooseFile: 'Choose…' }} pickFile={pickFile} />)
    const runButton = document.querySelector<HTMLButtonElement>('[data-testid="command-dialog-run"]')!
    expect(runButton.disabled).toBe(true)
    const choose = document.querySelector<HTMLButtonElement>('[data-testid="param-file-choose"]')!
    expect(choose.textContent).toBe('Choose…')
    await act(async () => choose.click())
    expect(pickFile).toHaveBeenCalledWith(expect.objectContaining({ name: 'file', access: 'read' }))
    expect(document.querySelector('[data-testid="param-file-name"]')!.textContent).toBe('a.pdf')
    expect(runButton.disabled).toBe(false)
    act(() => runButton.click())
    expect(onRun).toHaveBeenCalledWith({ file: 'fh_a' })
  })
})
