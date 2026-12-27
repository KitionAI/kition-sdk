// @vitest-environment jsdom
/**
 * The engine worker's read-only guard (`document.readOnly`), driven through its `handle` with a
 * fake kit module document: which calls it refuses by rule, and the backstop that undoes and refuses
 * an allowed call that still committed to the KDM state.
 *
 * The comment backstop reads what a change touched with `@kition/kdm`'s `ChangeAudit`; here the
 * fake engine's change exports are tokens (`{"after": seq}` or `{"snapshot": seq}`) and a stand-in
 * audit reads what each change of the fake engine's log touched: `Type` (an object of that type),
 * `Type.field` (that field of one that stays) or `+Type` (one made or deleted). The rule that judges
 * it is KDM's own `touchesOnlyComments`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitModuleDocument, KitModuleManifest } from './kitModule'
import { commentCommands, commentObjectsOf, editsDocument, hiddenInReadOnly, isReadOnlyError, refusedReadOnly } from './readOnly'

const fake = vi.hoisted(() => ({
  doc: null as unknown,
  log: [] as string[][],
  /** The line of changes the log is on, and what everybody agreed on of it (`kdmDocument`'s `live`). */
  line: 0,
  agreed: null as number | null,
  /** A version's bytes: its line in the first 16, its number at the end. */
  at: (line: number, seq: number) => {
    const bytes = new Uint8Array(24)
    bytes[0] = line
    bytes[23] = seq
    return bytes
  },
}))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => fake.doc,
  createKitModuleDocument: () => fake.doc,
}))

vi.mock('@kition/kdm', async (actual) => {
  const kdm = await actual<typeof import('@kition/kdm')>()
  type Token = { line: number; snapshot?: number; after?: number }
  const read = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as Token
  /** Follows the fake engine's log (`fake.log`, the object types each change touched, in order). */
  class ChangeAudit {
    private constructor(
      private line: number,
      private seq: number,
    ) {}
    static load(bytes: Uint8Array) {
      const token = read(bytes)
      if (token.snapshot === undefined) throw new Error('not a snapshot')
      return new ChangeAudit(token.line, token.snapshot)
    }
    version() {
      return { encode: () => fake.at(this.line, this.seq) }
    }
    follow(bytes: Uint8Array) {
      this.touched(bytes)
    }
    touched(bytes: Uint8Array) {
      const token = read(bytes)
      const objects = new Map<string, string | null>()
      const fields = new Map<string, Set<string>>()
      const made = new Set<string>()
      if (token.snapshot !== undefined) {
        this.line = token.line
        this.seq = token.snapshot
        return { objects, fields, made, outside: true }
      }
      if (token.line !== this.line || token.after !== this.seq) throw new Error('stale')
      fake.log.slice(this.seq).forEach((entries, index) =>
        entries.forEach((entry) => {
          const [type, field] = entry.replace(/^\+/, '').split('.')
          const id = `${this.seq + index}:${entry}`
          objects.set(id, type)
          if (entry.startsWith('+')) made.add(id)
          if (field) fields.set(id, new Set([field]))
        }),
      )
      this.seq = fake.log.length
      return { objects, fields, made, outside: false }
    }
  }
  return { ChangeAudit, touchesOnlyComments: kdm.touchesOnlyComments }
})

const { handle } = await import('./kitEngine.worker')

type Catalog = Array<{ id: string; mutates: boolean }>

const CATALOG: Catalog = [
  { id: 'slide.new', mutates: true },
  { id: 'slide.go', mutates: false },
  { id: 'edit.undo', mutates: false },
  { id: 'edit.redo', mutates: false },
  { id: 'file.save', mutates: false },
  { id: 'file.exportPdf', mutates: false },
  { id: 'view.zoomIn', mutates: true },
  { id: 'playhead.set', mutates: true },
  { id: 'sequence.open', mutates: true },
  { id: 'sequence.lift', mutates: true },
  { id: 'view.rulers', mutates: true },
]

/** A document whose KDM state version moves on `commits` commands and on `undo`. */
function fakeDocument(options: { kdmState?: boolean; commits?: string[]; dirties?: string[] } = {}) {
  const kdmState = options.kdmState ?? true
  const state = { version: 1, dirty: false, ran: [] as string[], undone: 0, called: [] as string[] }
  const doc = {
    width: 10,
    height: 10,
    get revision() {
      return BigInt(state.ran.length)
    },
    get dirty() {
      return state.dirty
    },
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: (command: string) => {
      state.ran.push(command)
      if (options.commits?.includes(command)) {
        state.version += 1
        state.dirty = true
      }
      if (options.dirties?.includes(command)) state.dirty = true
      return '{}'
    },
    inspect: () => '{}',
    commands: () => JSON.stringify(CATALOG.map((item) => ({ ...item, title: item.id, menu: [], shortcut: null, enabled: true }))),
    save: () => new Uint8Array([1]),
    markSaved: () => {
      state.dirty = false
    },
    free: () => undefined,
    ...(kdmState
      ? {
          version: () => new Uint8Array([state.version]),
          undo: () => {
            state.undone += 1
            state.version += 1
            state.dirty = false
            return '{"done":true}'
          },
          exportChanges: () => new Uint8Array(),
          importChanges: () => {
            state.version += 1
            return '{"kind":"full"}'
          },
          addBlobs: () => undefined,
          blobs: () => new Uint8Array(),
          redo: () => '{"done":false}',
          executeAs: () => '{}',
        }
      : {}),
    tools: () => '[]',
    tool: () => 'select',
    selectTool: () => '{}',
    toolState: () => '{}',
    pointer: (json: string) => {
      state.called.push(`pointer ${json}`)
      return '{}'
    },
    toolKey: () => '{}',
    toolText: () => '{}',
    thumbnail: () => 'ok',
  }
  fake.doc = doc as unknown as KitModuleDocument
  return state
}

const manifest = { kitId: 'kit.test', module: 'test', documentClass: 'TestDocument' } as KitModuleManifest

async function open(readOnly: boolean) {
  await handle({ method: 'open', manifest, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null, readOnly })
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('the call was not refused')
}

const execute = (command: string) => handle({ method: 'execute', command, params: {} })

/**
 * The commands that only read and that the command naming standard (2026-11-25) moved into `file`:
 * each ran for a viewer under its old id, and runs under its new one. Old id, new id, kit.
 */
const RENAMED_READS: Array<[string, string, string]> = [
  ['document.bytes', 'file.bytes', 'cad'],
  ['time', 'file.time', 'cad'],
  ['status', 'file.status', 'cad'],
  ['drawing.inspect', 'file.inspect', 'cad'],
  ['review.wordCount', 'file.wordCount', 'doc'],
  ['document.inspect', 'file.inspect', 'doc, layout, photo, sheet, slide, vector'],
  ['document.text', 'file.text', 'doc'],
  ['document.paragraph', 'file.paragraph', 'doc'],
  ['document.selection', 'file.selection', 'doc'],
  ['document.layout', 'file.layout', 'doc'],
  ['project.inspect', 'file.inspect', 'film'],
  ['document.list', 'file.list', 'layout'],
  ['document.history', 'file.history', 'layout'],
  ['doc_info', 'file.getInfo', 'pdf'],
  ['doc_hidden_info', 'file.getHiddenInfo', 'pdf'],
  ['doc_compare', 'file.compare', 'pdf'],
  ['doc_audit_space', 'file.auditSpace', 'pdf'],
  ['doc_inspect', 'file.inspect', 'pdf'],
  ['render_preview', 'file.render', 'pdf'],
  ['document.activate', 'file.activate', 'photo, vector'],
  ['document.move', 'file.move', 'photo'],
  ['document.pixel', 'file.pixel', 'photo'],
  ['document.sampleColor', 'file.sampleColor', 'photo'],
  ['document.presets.list', 'file.presets.list', 'photo'],
  ['document.presets.get', 'file.presets.get', 'photo'],
  ['table.documents.get', 'file.get', 'table'],
  ['table.import.preview', 'file.previewImport', 'table'],
  ['table.read', 'file.read', 'table'],
  ['table.file.render', 'file.render', 'table'],
  ['table.file.outline', 'file.outline', 'table'],
  ['document.node', 'file.node', 'vector'],
  ['document.find', 'file.find', 'vector'],
  ['document.json', 'file.json', 'vector'],
  ['document.serialize', 'file.serialize', 'vector'],
  ['document.formats', 'file.formats', 'vector'],
  ['document.pdfInfo', 'file.pdfInfo', 'vector'],
  ['document.info', 'file.getInfo', 'vector'],
  ['document.pdfSettings', 'file.pdfSettings', 'vector'],
  ['document.dxfInfo', 'file.dxfInfo', 'vector'],
]

describe('the read-only rules', () => {
  it('let the reads the command naming standard moved into file run where their old ids ran, for a viewer and a commenter', () => {
    const comments = commentCommands(['comment.add'], true)
    for (const [old, id, kit] of RENAMED_READS) {
      expect(editsDocument({ id: old, mutates: false }), `${old} (${kit}) before`).toBe(false)
      expect(editsDocument({ id, mutates: false }), `${id} (${kit}, was ${old})`).toBe(false)
      expect(refusedReadOnly({ id, mutates: false }, comments), `${id} for a commenter`).toBe(false)
      expect(refusedReadOnly({ id, mutates: false }, new Set()), `${id} for a viewer`).toBe(false)
    }
    // One id that reads in one kit edits in another, which flags it: Layout's file.activate, Doc's file.compare.
    expect(editsDocument({ id: 'file.activate', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'file.compare', mutates: true })).toBe(true)
    // CAD's history, renamed from `undo`, `u` and `redo`, stays refused whatever its flag.
    for (const id of ['edit.undoMany', 'edit.undoStep', 'edit.redoStep']) expect(editsDocument({ id, mutates: false }), id).toBe(true)
    // Nothing that writes the file runs.
    for (const id of ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.close', 'file.revert', 'file.import']) expect(editsDocument({ id, mutates: false }), id).toBe(true)
  })

  it('refuse edits, the history, and file commands that are not exports', () => {
    expect(editsDocument({ id: 'slide.new', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'edit.undo', mutates: false })).toBe(true)
    expect(editsDocument({ id: 'file.save', mutates: false })).toBe(true)
    expect(editsDocument({ id: 'file.exportPdf', mutates: true })).toBe(false)
  })

  it('let viewing commands run whatever their kit flags', () => {
    expect(editsDocument({ id: 'view.zoomIn', mutates: true })).toBe(false)
    expect(editsDocument({ id: 'edit.selectAll', mutates: true })).toBe(false)
    expect(editsDocument({ id: 'playhead.set', mutates: true })).toBe(false)
    expect(editsDocument({ id: 'sequence.open', mutates: true })).toBe(false)
    expect(editsDocument({ id: 'sequence.lift', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'slide.go', mutates: false })).toBe(false)
  })

  it('refuse view and selection commands that are document settings', () => {
    expect(editsDocument({ id: 'view.freezePanes', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'view.addGuide', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'select.save', mutates: true })).toBe(true)
    expect(editsDocument({ id: 'view.zoom', mutates: true })).toBe(false)
  })

  it('follow the flag of a selection command: one that writes a mask or a layer is refused (sdk-v3)', () => {
    expect(editsDocument({ id: 'select.edgeRefine', mutates: true })).toBe(true)
    expect(refusedReadOnly({ id: 'select.edgeRefine', mutates: true }, new Set())).toBe(true)
    expect(refusedReadOnly({ id: 'select.edgeRefine', mutates: true }, commentCommands(['comment.add'], true))).toBe(true)
    expect(editsDocument({ id: 'select.rect', mutates: false })).toBe(false)
    expect(editsDocument({ id: 'select.all' })).toBe(false)
  })

  it('leave the history out of every read-only session but a commenter, who sees only what they may run (sdk-v3)', () => {
    const viewer = new Set<string>()
    for (const id of ['edit.undo', 'edit.redo', 'edit.undoMany', 'edit.undoStep', 'edit.redoStep']) expect(hiddenInReadOnly({ id, mutates: false }, viewer), id).toBe(true)
    // A viewer's other edits stay, disabled.
    expect(hiddenInReadOnly({ id: 'slide.new', mutates: true }, viewer)).toBe(false)
    expect(hiddenInReadOnly({ id: 'view.zoomIn', mutates: false }, viewer)).toBe(false)
    const commenter = commentCommands(['comment.add'], true)
    expect(hiddenInReadOnly({ id: 'edit.undo', mutates: false }, commenter)).toBe(false)
    expect(hiddenInReadOnly({ id: 'edit.redo', mutates: false }, commenter)).toBe(false)
    expect(hiddenInReadOnly({ id: 'comment.add', mutates: true }, commenter)).toBe(false)
    expect(hiddenInReadOnly({ id: 'slide.new', mutates: true }, commenter)).toBe(true)
  })
})

describe('the engine worker, read-only', () => {
  beforeEach(() => {
    fake.doc = null
  })

  it('refuses editing commands with the reason read-only and runs none of them', async () => {
    const state = fakeDocument()
    await open(true)
    for (const command of ['slide.new', 'edit.undo', 'edit.redo', 'file.save', 'sequence.lift']) {
      const error = await refusal(execute(command))
      expect(isReadOnlyError(error), command).toBe(true)
      expect((error as { reason: string }).reason).toBe('read-only')
    }
    expect(state.ran).toEqual([])
    expect(state.version).toBe(1)
  })

  it('refuses a selection command its kit flags as an edit and runs one it does not (sdk-v3)', async () => {
    const state = fakeDocument()
    const doc = fake.doc as KitModuleDocument
    doc.commands = () => JSON.stringify([{ id: 'select.edgeRefine', mutates: true }, { id: 'select.rect', mutates: false }].map((item) => ({ ...item, title: item.id, menu: [], shortcut: null, enabled: true })))
    await open(true)
    expect(isReadOnlyError(await refusal(execute('select.edgeRefine')))).toBe(true)
    await execute('select.rect')
    expect(state.ran).toEqual(['select.rect'])
  })

  it('runs viewing commands, exports, and commands that do not edit', async () => {
    const state = fakeDocument()
    await open(true)
    for (const command of ['slide.go', 'view.zoomIn', 'playhead.set', 'sequence.open', 'file.exportPdf', 'kit.unlisted']) await execute(command)
    expect(state.ran).toEqual(['slide.go', 'view.zoomIn', 'playhead.set', 'sequence.open', 'file.exportPdf', 'kit.unlisted'])
  })

  it('undoes and refuses an allowed command that committed to the KDM state anyway', async () => {
    const state = fakeDocument({ commits: ['view.rulers'] })
    await open(true)
    const error = await refusal(execute('view.rulers'))
    expect(isReadOnlyError(error)).toBe(true)
    expect(state.undone).toBe(1)
    expect(state.dirty).toBe(false)
  })

  it.each(['viewer', 'commenter'] as const)('undoes an agent command misdeclared as a read for a %s (EM32)', async (role) => {
    const { text, state } = kdmDocument()
    const doc = fake.doc as KitModuleDocument
    doc.commands = () => JSON.stringify([{ id: 'text.insert', title: 'Insert', enabled: true, mutates: false }])
    doc.executeAs = (command, params) => doc.execute(command, params)
    await openAs(role)
    const error = await refusal(handle({ method: 'execute', command: 'text.insert', params: {}, origin: { kind: 'agent', principal: 'reader' } }))
    expect(error).toMatchObject({ reason: 'read-only' })
    expect(state.ran).toEqual(['text.insert'])
    expect(state.undone).toBe(1)
    expect(text()).toBe('Hello')
  })

  it('without a KDM state, undoes and refuses an allowed command that made the document unsaved', async () => {
    const state = fakeDocument({ kdmState: false, dirties: ['view.rulers', 'edit.undo'] })
    await open(true)
    expect(isReadOnlyError(await refusal(execute('view.rulers')))).toBe(true)
    // An engine without the session's undo is asked for its own Undo command.
    expect(state.ran).toEqual(['view.rulers', 'edit.undo'])
  })

  it('refuses the engine tools that edit and answers the ones that read', async () => {
    const state = fakeDocument()
    await open(true)
    for (const name of ['pointer', 'toolKey', 'toolText'] as const) {
      expect(isReadOnlyError(await refusal(handle({ method: 'tool', name, args: ['{}'], settled: true }))), name).toBe(true)
    }
    expect(state.called).toEqual([])
    for (const name of ['tools', 'tool', 'toolState', 'selectTool'] as const) await handle({ method: 'tool', name, args: [], settled: false })
  })

  it('refuses markSaved and keeps save, room imports, and other extras', async () => {
    const state = fakeDocument()
    await open(true)
    expect(isReadOnlyError(await refusal(handle({ method: 'markSaved' })))).toBe(true)
    await handle({ method: 'save' })
    await handle({ method: 'kdmStateImport', changes: new ArrayBuffer(1), blobs: new ArrayBuffer(0) })
    expect(state.version).toBe(2)
    expect((await handle({ method: 'invoke', name: 'thumbnail', args: [] })).value).toBe('ok')
  })

  it('never reports unsaved changes, even after room imports', async () => {
    const state = fakeDocument()
    await open(true)
    state.dirty = true
    const imported = await handle({ method: 'kdmStateImport', changes: new ArrayBuffer(1), blobs: new ArrayBuffer(0) })
    expect((imported.value as { info: { dirty: boolean } }).info.dirty).toBe(false)
  })

  it('refuses an extra that committed to the KDM state', async () => {
    const state = fakeDocument()
    ;(fake.doc as Record<string, unknown>).nudge = () => {
      state.version += 1
    }
    await open(true)
    expect(isReadOnlyError(await refusal(handle({ method: 'invoke', name: 'nudge', args: [] })))).toBe(true)
    expect(state.undone).toBe(1)
  })
})

describe('the comment commands of a read-only session', () => {
  it('are the listed ones for a commenter, never the history or file commands, and none for a viewer', () => {
    const listed = ['comment.add', 'comment.reply', 'edit.undo', 'file.save']
    expect([...commentCommands(listed, true)]).toEqual(['comment.add', 'comment.reply'])
    expect([...commentCommands(listed, false)]).toEqual([])
    expect([...commentCommands(undefined, true)]).toEqual([])
  })

  it('let a commenter through the read-only rules and nothing else', () => {
    const comments = commentCommands(['comment.add'], true)
    expect(refusedReadOnly({ id: 'comment.add', mutates: true }, comments)).toBe(false)
    expect(refusedReadOnly({ id: 'comment.add', mutates: true }, new Set())).toBe(true)
    expect(refusedReadOnly({ id: 'slide.new', mutates: true }, comments)).toBe(true)
    expect(refusedReadOnly({ id: 'view.zoomIn', mutates: true }, comments)).toBe(false)
  })
})

const KDM_CATALOG: Catalog = [
  { id: 'comment.add', mutates: true },
  { id: 'comment.sneak', mutates: true },
  { id: 'comment.annotate', mutates: true },
  { id: 'comment.overreach', mutates: true },
  { id: 'comment.stray', mutates: true },
  { id: 'text.insert', mutates: true },
  { id: 'edit.undo', mutates: false },
  { id: 'file.save', mutates: false },
]

/** One step of the fake engine's history: what it does, how it is taken back, and the object types it touches. */
type Step = { apply: () => void; revert: () => void; types: string[] }

/**
 * A document whose KDM state is a text and its comment threads, with a log of the object types each
 * change touched (`fake.log`) and an undo history of its own: `comment.add` opens a thread,
 * `comment.sneak` opens one and edits the text as well, `text.insert` edits the text; the session's
 * undo takes the last back. `ownerEdit` is another person's edit in the same history. `lazy`: the
 * KDM state is made when its version is first asked for, as an engine's is.
 */
function kdmDocument(lazy = false) {
  Object.assign(fake, { log: [], line: 0, agreed: null })
  // The first change after what everybody agreed on begins a line of its own.
  const logged = (types: string[]) => {
    if (fake.agreed === fake.log.length) fake.line += 1
    fake.log.push(types)
  }
  const doc_ = { body: 'Hello', threads: 0 }
  const undoSteps: Step[] = []
  const redoSteps: Step[] = []
  const state = { ran: [] as string[], undone: 0, dirty: false, made: !lazy }
  const run = (step: Step) => {
    step.apply()
    logged(step.types)
  }
  const write = (step: Step) => {
    run(step)
    undoSteps.push(step)
    redoSteps.length = 0
  }
  const comment = (): Step => ({ apply: () => void (doc_.threads += 1), revert: () => void (doc_.threads -= 1), types: ['CommentThread', 'Comment'] })
  const insert = (at: number, text: string, types = ['Doc']): Step => {
    let was = ''
    return {
      apply: () => {
        was = doc_.body
        doc_.body = doc_.body.slice(0, at) + text + doc_.body.slice(at)
      },
      revert: () => void (doc_.body = was),
      types,
    }
  }
  const undo = () => {
    const step = undoSteps.pop()
    if (!step) return false
    step.revert()
    logged(step.types)
    redoSteps.push(step)
    return true
  }
  const redo = () => {
    const step = redoSteps.pop()
    if (!step) return false
    run(step)
    undoSteps.push(step)
    return true
  }
  // The owner's edit before the session: in the history, not the commenter's.
  write(insert(5, ''))
  const doc = {
    width: 10,
    height: 10,
    get revision() {
      return BigInt(state.ran.length + state.undone)
    },
    get dirty() {
      return state.dirty
    },
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: (command: string) => {
      state.ran.push(command)
      const writes: Record<string, () => Step> = {
        'comment.add': comment,
        'comment.sneak': () => {
          const thread = comment()
          const text = insert(5, '!')
          return { apply: () => (thread.apply(), text.apply()), revert: () => (text.revert(), thread.revert()), types: ['CommentThread', 'Comment', 'Doc'] }
        },
        'text.insert': () => insert(5, '?'),
        // A comment that is a page's annotation (PDF): the thread, the annotation in its page, the root's overlay.
        'comment.annotate': () => ({ ...comment(), types: ['+CommentThread', '+Comment', '+Annotation', 'Page.annotations', 'Pdf.overlay', 'Pdf.comments'] }),
        // The same, and a field of the page that is not the comment's.
        'comment.overreach': () => ({ ...comment(), types: ['+CommentThread', '+Comment', '+Annotation', 'Page.annotations', 'Page.label'] }),
        // The same, and an object of a type the kit does not declare.
        'comment.stray': () => ({ ...comment(), types: ['+CommentThread', '+Comment', '+Link', 'Page.links'] }),
      }
      const made = writes[command]
      if (made) {
        write(made())
        state.dirty = true
      }
      // The engine's own history, which holds this KDM state's edits.
      if (command === 'edit.undo') undo()
      if (command === 'edit.redo') redo()
      return '{}'
    },
    inspect: () => '{}',
    commands: () => JSON.stringify(KDM_CATALOG.map((item) => ({ ...item, title: item.id, menu: [], shortcut: null, enabled: true }))),
    save: () => new Uint8Array([1]),
    markSaved: () => {
      state.dirty = false
    },
    free: () => undefined,
    get hasKdmState() {
      return state.made
    },
    version: () => {
      state.made = true
      return fake.at(fake.line, fake.log.length)
    },
    exportChanges: (since: Uint8Array) =>
      new TextEncoder().encode(
        JSON.stringify(since.byteLength && since[0] === fake.line ? { line: fake.line, after: since[23] } : { line: fake.line, snapshot: fake.log.length }),
      ),
    importChanges: () => {
      fake.log.push(['Doc'])
      return '{"kind":"full"}'
    },
    addBlobs: () => undefined,
    blobs: () => new Uint8Array(),
    undo: () => {
      state.undone += 1
      undo()
      return '{"done":true}'
    },
    redo: () => {
      redo()
      return '{"done":true}'
    },
    canUndo: () => undoSteps.length > 0,
    canRedo: () => redoSteps.length > 0,
  }
  fake.doc = doc as unknown as KitModuleDocument
  return {
    state,
    text: () => doc_.body,
    threads: () => doc_.threads,
    canUndo: () => undoSteps.length > 0,
    ownerEdit: (text: string) => write(insert(0, text)),
    /** Others edit too, and agreed on all there is now. */
    live: () => {
      Object.assign(fake, { line: 0, agreed: fake.log.length })
      ;(fake.doc as KitModuleDocument).exportLive = () => new TextEncoder().encode(JSON.stringify({ line: 0, after: fake.agreed }))
    },
  }
}

const commenting = { ...manifest, commentCommands: ['comment.add', 'comment.sneak', 'edit.undo', 'file.save'] } as KitModuleManifest

async function openAs(role: 'commenter' | 'viewer', declared: KitModuleManifest = commenting) {
  await handle({ method: 'open', manifest: declared, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null, readOnly: true, canComment: role === 'commenter' })
}

describe('the engine worker, read-only for a commenter', () => {
  beforeEach(() => {
    fake.doc = null
  })

  it('runs a comment command, which stays and leaves nothing to save', async () => {
    const { threads, state } = kdmDocument()
    await openAs('commenter')
    const answer = await execute('comment.add')
    expect(threads()).toBe(1)
    expect(state.undone).toBe(0)
    expect((answer.value as { info: { dirty: boolean } }).info.dirty).toBe(false)
    // The file is not a commenter's to save.
    expect(isReadOnlyError(await refusal(handle({ method: 'markSaved' })))).toBe(true)
  })

  it("makes the KDM state for a commenter's first comment, where comments live", async () => {
    const { threads, state } = kdmDocument(true)
    await openAs('commenter')
    await execute('comment.add')
    expect(state.made).toBe(true)
    expect(threads()).toBe(1)
    expect(state.undone).toBe(0)
  })

  it('refuses a comment command for a viewer and runs none of it', async () => {
    const { threads, state } = kdmDocument()
    await openAs('viewer')
    expect(isReadOnlyError(await refusal(execute('comment.add')))).toBe(true)
    expect(state.ran).toEqual([])
    expect(threads()).toBe(0)
  })

  it('runs the reads the command naming standard moved into file for a commenter, as before the rename', async () => {
    const { state } = kdmDocument()
    await openAs('commenter')
    const ids = [...new Set(RENAMED_READS.map(([, id]) => id))]
    for (const id of ids) await execute(id)
    expect(state.ran).toEqual(ids)
  })

  it('refuses every edit that is not a comment command, the history and file commands even when listed', async () => {
    const { text, state } = kdmDocument()
    await openAs('commenter')
    for (const command of ['text.insert', 'edit.undo', 'file.save']) expect(isReadOnlyError(await refusal(execute(command))), command).toBe(true)
    expect(state.ran).toEqual([])
    expect(text()).toBe('Hello')
  })

  it('keeps a comment while others edit, and still refuses what is more than one', async () => {
    const { threads, text, state, live } = kdmDocument()
    await openAs('commenter')
    live()
    await execute('comment.add')
    expect(threads()).toBe(1)
    // Before and after the others have it.
    await execute('comment.add')
    live()
    await execute('comment.add')
    expect(threads()).toBe(3)
    live()
    expect(isReadOnlyError(await refusal(execute('comment.sneak')))).toBe(true)
    expect([threads(), text(), state.undone]).toEqual([3, 'Hello', 1])
    await execute('comment.add')
    expect(threads()).toBe(4)
  })

  it("undoes and redoes the commenter's own comments, and nothing before them", async () => {
    const { text, threads, canUndo } = kdmDocument()
    await openAs('commenter')
    const history = (answer: { value: unknown }) => {
      const { canUndo, canRedo } = (answer.value as { info: { canUndo: boolean; canRedo: boolean } }).info
      return { canUndo, canRedo }
    }
    // Nothing of theirs yet: the owner's edit before the session is not theirs to undo.
    expect(canUndo()).toBe(true)
    expect(isReadOnlyError(await refusal(execute('edit.undo')))).toBe(true)
    expect(history(await execute('comment.add'))).toEqual({ canUndo: true, canRedo: false })
    expect(history(await execute('edit.undo'))).toEqual({ canUndo: false, canRedo: true })
    expect(threads()).toBe(0)
    expect(history(await execute('edit.redo'))).toEqual({ canUndo: true, canRedo: false })
    expect(threads()).toBe(1)
    expect(isReadOnlyError(await refusal(execute('edit.redo')))).toBe(true)
    await execute('edit.undo')
    // The comment is undone; another Undo would reach the text, and is refused before it runs.
    expect(isReadOnlyError(await refusal(execute('edit.undo')))).toBe(true)
    expect(text()).toBe('Hello')
    expect(threads()).toBe(0)
    // A new comment drops what was undone: nothing is left to redo.
    await execute('comment.add')
    expect(isReadOnlyError(await refusal(execute('edit.redo')))).toBe(true)
    expect(threads()).toBe(1)
  })

  it("runs an agent's comment as the agent, and keeps its undo apart from the person's", async () => {
    const { state, threads } = kdmDocument()
    const by: string[] = []
    const document = fake.doc as unknown as { execute: (command: string) => string; executeAs?: unknown }
    document.executeAs = (command: string, params: string) => {
      by.push(`${command} ${params}`)
      return document.execute(command)
    }
    await openAs('commenter')
    const asAgent = (command: string, params: Record<string, unknown> = {}) => handle({ method: 'execute', command, params, origin: { kind: 'agent', principal: 'local' } })
    // The person's comment is not the agent's to undo, nor the agent's the person's.
    await execute('comment.add')
    expect(by).toEqual([])
    expect(isReadOnlyError(await refusal(asAgent('edit.undo', { scope: 'agent' })))).toBe(true)
    await execute('edit.undo')
    await asAgent('comment.add')
    expect(by).toEqual(['comment.add {}'])
    expect(threads()).toBe(1)
    const ran = state.ran.length
    expect(isReadOnlyError(await refusal(execute('edit.undo')))).toBe(true)
    expect(state.ran.length).toBe(ran)
    await asAgent('edit.undo', { scope: 'agent' })
    expect(by).toEqual(['comment.add {}', 'edit.undo {"scope":"agent"}'])
    expect(threads()).toBe(0)
  })

  it("takes back an agent's comment command that changed the content too in the agent's undo", async () => {
    const { text, threads } = kdmDocument()
    const by: string[] = []
    const document = fake.doc as unknown as { execute: (command: string) => string; executeAs?: unknown }
    document.executeAs = (command: string, params: string) => {
      by.push(`${command} ${params}`)
      return document.execute(command)
    }
    await openAs('commenter')
    expect(isReadOnlyError(await refusal(handle({ method: 'execute', command: 'comment.sneak', params: {}, origin: { kind: 'agent', principal: 'local' } })))).toBe(true)
    expect(by).toEqual(['comment.sneak {}', 'edit.undo {"scope":"agent"}'])
    expect([text(), threads()]).toEqual(['Hello', 0])
  })

  it("runs an agent's comment where its `on` or its own selection says, and leaves the person's selection", async () => {
    const { threads } = kdmDocument()
    const editor = { selection: 'paragraph 9' }
    const landed: string[] = []
    const document = fake.doc as unknown as Record<string, unknown> & { execute: (command: string) => string }
    Object.assign(document, {
      editorState: () => JSON.stringify(editor),
      restoreEditorState: (state: string) => void Object.assign(editor, JSON.parse(state)),
      setContext: (context: string) => void (editor.selection = (JSON.parse(context) as { on: string[] }).on[0]),
      executeAs: (command: string, params: string, _origin: string, published?: boolean) => {
        if (command === 'select.range') editor.selection = (JSON.parse(params) as { target: string }).target
        if (command === 'comment.add') landed.push(`${editor.selection}${published ? ', as the tools list it' : ''}`)
        return document.execute(command)
      },
    })
    await openAs('commenter')
    type Agent = { state: string | null; set: { on: string[] } | null }
    const step = async (command: string, params: Record<string, unknown>, agent: Agent) =>
      ((await handle({ method: 'execute', command, params, origin: { kind: 'agent', principal: 'local' }, agent, published: true })) as { value: { state: string } }).value.state

    const state = await step('comment.add', {}, { state: null, set: { on: ['paragraph 2'] } })
    expect(state).toBe('{"selection":"paragraph 2"}')
    const selected = await step('select.range', { target: 'paragraph 4' }, { state, set: null })
    await step('comment.add', {}, { state: selected, set: null })
    expect(landed).toEqual(['paragraph 2, as the tools list it', 'paragraph 4, as the tools list it'])
    expect(editor.selection).toBe('paragraph 9')
    // One that changed more than comments is taken back as before, and the person's selection stays too.
    expect(isReadOnlyError(await refusal(step('comment.sneak', {}, { state: null, set: { on: ['paragraph 2'] } })))).toBe(true)
    expect([threads(), editor.selection]).toEqual([2, 'paragraph 9'])
  })

  it("takes back and refuses an Undo whose engine history reaches past the commenter's comments", async () => {
    const { text, threads, ownerEdit } = kdmDocument()
    await openAs('commenter')
    await execute('comment.add')
    // An engine whose own history holds an edit that is not the commenter's above their comment.
    ownerEdit('> ')
    const error = await refusal(execute('edit.undo'))
    expect(isReadOnlyError(error)).toBe(true)
    expect(String((error as Error).message)).toMatch(/changed more than comments/)
    expect(text()).toBe('> Hello')
    expect(threads()).toBe(1)
  })

  it('refuses Undo and Redo for a viewer', async () => {
    const { text } = kdmDocument()
    await openAs('viewer')
    expect(isReadOnlyError(await refusal(execute('edit.undo')))).toBe(true)
    expect(isReadOnlyError(await refusal(execute('edit.redo')))).toBe(true)
    expect(text()).toBe('Hello')
  })

  it('undoes and refuses a comment command that changed the content too', async () => {
    const { text, threads, state, ownerEdit } = kdmDocument()
    await openAs('commenter')
    const error = await refusal(execute('comment.sneak'))
    expect(isReadOnlyError(error)).toBe(true)
    expect(String((error as Error).message)).toMatch(/changed more than comments/)
    expect(state.undone).toBe(1)
    expect(text()).toBe('Hello')
    expect(threads()).toBe(0)
    // What came before (the undo, another KDM state's edits) is not held against the next comment.
    ownerEdit('> ')
    await execute('comment.add')
    expect(threads()).toBe(1)
    expect(state.undone).toBe(1)
  })
})

describe('the engine worker, read-only for a commenter, with comments that are objects of the content (comments-by-hand-1216 shared-2)', () => {
  const ANNOTATIONS = { Pdf: ['overlay', 'comments'], Page: ['annotations'], Annotation: ['body'], Doc: ['body'] }
  const annotating = { ...commenting, commentCommands: [...(commenting.commentCommands ?? []), 'comment.annotate', 'comment.overreach', 'comment.stray'], commentObjects: ANNOTATIONS } as KitModuleManifest

  it('runs a comment command that changes the objects and fields the kit declares its comments are made of', async () => {
    const { threads, state } = kdmDocument()
    await openAs('commenter', annotating)
    await execute('comment.annotate')
    expect(threads()).toBe(1)
    expect(state.undone).toBe(0)
  })

  it('refuses it as before when the kit declares nothing', async () => {
    const { threads, state } = kdmDocument()
    await openAs('commenter', { ...annotating, commentObjects: undefined } as KitModuleManifest)
    const error = await refusal(execute('comment.annotate'))
    expect(String((error as Error).message)).toMatch(/changed more than comments/)
    expect(state.undone).toBe(1)
    expect(threads()).toBe(0)
  })

  it('takes back and refuses a comment command that changes a field or a type the kit does not declare', async () => {
    const { threads, state } = kdmDocument()
    await openAs('commenter', annotating)
    for (const command of ['comment.overreach', 'comment.stray']) {
      const error = await refusal(execute(command))
      expect(isReadOnlyError(error), command).toBe(true)
      expect(String((error as Error).message)).toMatch(/changed more than comments/)
    }
    expect(state.undone).toBe(2)
    expect(threads()).toBe(0)
  })

  it('still refuses an edit that is not a comment command, whatever the declaration lists', async () => {
    const { text, state } = kdmDocument()
    await openAs('commenter', annotating)
    expect(isReadOnlyError(await refusal(execute('text.insert')))).toBe(true)
    expect(state.ran).toEqual([])
    expect(text()).toBe('Hello')
  })

  it('leaves out a declaration that is not a list of fields, and the comment types themselves', () => {
    expect(commentObjectsOf({ Page: ['annotations'], Link: 'url', Annotation: [1], CommentThread: ['anchor'] })).toEqual({ Page: ['annotations'] })
    expect(commentObjectsOf(['Page'])).toEqual({})
    expect(commentObjectsOf(undefined)).toEqual({})
  })
})

describe('the engine worker, editable', () => {
  it('runs edits and the backstop does not apply', async () => {
    const state = fakeDocument({ commits: ['slide.new'] })
    await open(false)
    await execute('slide.new')
    await execute('edit.undo')
    await handle({ method: 'tool', name: 'pointer', args: ['{}'], settled: true })
    await handle({ method: 'markSaved' })
    expect(state.ran).toEqual(['slide.new', 'edit.undo'])
    expect(state.undone).toBe(0)
  })

  it('never lets invoke reach the session methods that edit around the contract', async () => {
    fakeDocument()
    await open(false)
    for (const name of ['executeAs', 'undo', 'redo', 'importChanges', 'addBlobs']) {
      await expect(handle({ method: 'invoke', name, args: [] }), name).rejects.toThrow(/not open to editors/)
    }
  })
})

describe('the engine worker, schema versions (KitModel rule M5a)', () => {
  it('reads them when a document opens and after imports, for an engine that answers them', async () => {
    kdmDocument()
    let author: number | null = null
    Object.assign(fake.doc as object, { schemaVersion: () => 1, authorSchemaVersion: () => author })
    const opened = await handle({ method: 'open', manifest, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null })
    expect((opened.value as { schema: unknown }).schema).toEqual({ reads: 1, newestAuthor: null })
    // A newer kit's change arrives from the room.
    author = 3
    const imported = await handle({ method: 'kdmStateImport', changes: new Uint8Array([1]).buffer, blobs: new ArrayBuffer(0) })
    expect((imported.value as { info: { schema: unknown } }).info.schema).toEqual({ reads: 1, newestAuthor: 3 })
    // The person's own edits do not read them again.
    author = 4
    const edited = await execute('text.insert')
    expect((edited.value as { info: { schema: unknown } }).info.schema).toEqual({ reads: 1, newestAuthor: 3 })
  })

  it('has none for an engine that does not answer them, or has not made its KDM state', async () => {
    kdmDocument()
    const opened = await handle({ method: 'open', manifest, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null })
    expect((opened.value as { schema: unknown }).schema).toBeNull()
    kdmDocument(true)
    Object.assign(fake.doc as object, { schemaVersion: () => 1, authorSchemaVersion: () => 2 })
    const lazy = await handle({ method: 'open', manifest, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null })
    expect((lazy.value as { schema: unknown }).schema).toBeNull()
  })
})

describe('a command that edits only with some parameters (KitCommon §3.1)', () => {
  it('reads file.properties without set, and edits with it', async () => {
    const { editsDocument, refusedReadOnly } = await import('./readOnly')
    expect(editsDocument({ id: 'file.properties', mutates: true })).toBe(false)
    expect(editsDocument({ id: 'file.properties', mutates: true }, {})).toBe(false)
    expect(editsDocument({ id: 'file.properties', mutates: true }, { set: { title: 'x' } })).toBe(true)
    expect(refusedReadOnly({ id: 'file.properties', mutates: true }, new Set(), { set: {} })).toBe(true)
  })
})

describe('the comment role the engine is told (one permission rule, document-data-1218 phase 7)', () => {
  it('tells an engine with setCommentRole edit, comment or view as the session opens', async () => {
    const roles: string[] = []
    for (const [readOnly, canComment] of [
      [false, false],
      [true, true],
      [true, false],
    ] as const) {
      fakeDocument()
      ;(fake.doc as { setCommentRole?: (role: string) => void }).setCommentRole = (role) => void roles.push(role)
      await handle({ method: 'open', manifest, name: 'a.pptx', bytes: new ArrayBuffer(1), lent: null, kdmState: null, readOnly, canComment })
    }
    expect(roles).toEqual(['edit', 'comment', 'view'])
    // An engine without it opens as before.
    fakeDocument()
    await open(true)
    expect(roles).toHaveLength(3)
  })

  it("tells an engine with setCommentName the person's name, empty when the host gives none (name-only authors)", async () => {
    const names: string[] = []
    for (const commentName of ['Robin', undefined]) {
      fakeDocument()
      ;(fake.doc as { setCommentName?: (name: string) => void }).setCommentName = (name) => void names.push(name)
      await handle({ method: 'open', manifest, name: 'a.docx', bytes: new ArrayBuffer(1), lent: null, kdmState: null, readOnly: true, canComment: true, ...(commentName ? { commentName } : {}) })
    }
    expect(names).toEqual(['Robin', ''])
  })
})
