/**
 * An agent's draft of the open document (Kit UI protocol section 7d; standard 2.0 A12 to A15): a
 * second engine, in its own worker, on a fork of the document's KDM state. The agent's `ai/*` calls
 * with `draft: true` run there; the live document stays as it is until the person merges the
 * draft (its changes since the fork, taken into the document as one undo step labelled as the
 * agent's) or discards it. The draft lives in this page only: in a co-edited document it is the
 * person's own, and the room sees nothing of it until it is merged.
 */
import type { DraftComparison, DraftInfo, DraftOrigin, DraftSummary } from '@kition/kit-ui-protocol'
import type { KitEngine } from './kitEngine'
import { encryptedRefusal } from './refusal'

/** What a draft needs from the live document (`useKitDocument`'s `draft`). */
export type KitDraftHost = {
  /** Starts the draft's engine on a fork of the document; `base` is the version it forked at. */
  open: () => Promise<{ engine: KitEngine; base: ArrayBuffer }>
  /** Takes the draft's changes into the document through its engine's `mergeChanges`. */
  merge: (changes: ArrayBuffer, blobs: ArrayBuffer, origin: DraftOrigin) => Promise<DraftSummary>
  /** What merging them would change, through the engine's `compareChanges`. */
  compare: (changes: ArrayBuffer) => Promise<DraftSummary>
  /** A PNG of the live document (base64), or null when its engine cannot render. */
  preview: (maxSize: number) => Promise<string | null>
  /**
   * A PNG (base64) of the document as merging the draft's changes would leave it, the kit's
   * repair included (data model 6.6: the preview is what accepting gives): the changes merged on
   * a scratch engine opened on the document now, through its engine's `mergeChanges`; null when
   * that engine cannot render.
   */
  mergedPreview: (changes: ArrayBuffer, blobs: ArrayBuffer, maxSize: number) => Promise<string | null>
  /** Hears every change of the draft's state (`draft/changed`). */
  changed: (info: DraftInfo) => void
}

/** The most pixels on a preview's longer side, as for every other picture of a document (KHP A39). */
export const PREVIEW_LIMIT = 4096

/** The whole document as a PNG, at most `maxSize` pixels (up to `PREVIEW_LIMIT`) on its longer side, as base64. */
export async function previewPng(engine: KitEngine, maxSize: number) {
  const scale = Math.min(1, Math.min(maxSize, PREVIEW_LIMIT) / Math.max(1, engine.width, engine.height))
  const width = Math.max(1, Math.round(engine.width * scale))
  const height = Math.max(1, Math.round(engine.height * scale))
  const rgba = await engine.render(0, 0, scale, width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength), width, height), 0, 0)
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
}

/** `id` tells this draft from the document's other ones: two forks of one state count their changes alike. */
type Open = { id: string; engine: KitEngine; base: ArrayBuffer; state: 'open' | 'ready' }

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/** The version of the draft's content: its KDM state's (which the draft's engine follows), in this draft. */
const versionOf = ({ id, engine: { info } }: Open) => `${id}-${info.kdmState ? hex(info.kdmState) : info.revision}`

const NO_DRAFT = 'there is no draft of this document: run the agent with `draft: true` first'

/** Protection is set in the document itself: merging a draft would carry a protected document's content into a plain one (document data D21). */
function takesNoPassword(engine: KitEngine) {
  if (engine.info.encrypted) throw encryptedRefusal('a draft takes no password: undo it there or discard the draft, and set it in the document itself')
}

/** The draft of one open document. Calls are answered in the order they are made. */
export class KitDraft {
  private current: Open | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private readonly host: KitDraftHost) {}

  /** The draft's state now. */
  info(): DraftInfo {
    const open = this.current
    return open ? { state: open.state, revision: open.engine.info.revision, version: versionOf(open) } : { state: 'none', revision: null, version: null }
  }

  /** Runs `work` after the calls made before it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  private tell() {
    this.host.changed(this.info())
  }

  private need(): Open {
    if (!this.current) throw new Error(NO_DRAFT)
    return this.current
  }

  /**
   * The draft's engine, opened now when `create` and there is none. Work on it moves a ready draft
   * back to the agent (`open`).
   */
  engine(create: boolean): Promise<KitEngine> {
    return this.work(create, async (engine) => engine)
  }

  /**
   * `call` on the draft's engine (opened as `engine` opens it), after the calls made before it and
   * before those made later: no comparison, review, merge or other run meets part of an agent's run.
   * A draft takes no password: a run that gave it one is refused, and so is all that is asked of the
   * draft until the password is off again.
   */
  work<T>(create: boolean, call: (engine: KitEngine) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      if (this.closed) throw new Error('the document was closed')
      if (!this.current) {
        if (!create) throw new Error(NO_DRAFT)
        const { engine, base } = await this.host.open()
        if (this.closed) {
          engine.dispose()
          throw new Error('the document was closed')
        }
        this.current = { id: hex(crypto.getRandomValues(new Uint8Array(8))), engine, base, state: 'open' }
        this.tell()
      }
      const { engine } = this.current
      const answer = await call(engine)
      takesNoPassword(engine)
      return answer
    })
  }

  /** The agent changed the draft: it is the agent's again, and the host hears the new revision. */
  edited() {
    if (!this.current) return
    this.current.state = 'open'
    this.tell()
  }

  /** The agent asks for review. */
  ready(): Promise<DraftInfo> {
    return this.serial(async () => {
      this.need().state = 'ready'
      this.tell()
      return this.info()
    })
  }

  /** Sends the draft back to the agent. */
  reopen(): Promise<DraftInfo> {
    return this.serial(async () => {
      this.need().state = 'open'
      this.tell()
      return this.info()
    })
  }

  /** The draft's changes since it was forked, with their blobs. */
  private async changes(open: Open) {
    takesNoPassword(open.engine)
    return open.engine.kdmStateExport(open.base.slice(0))
  }

  /**
   * The comparison of the draft with the document now: what merging it changes, the document
   * rendered, and the merge rendered with its repair (never the draft's own engine, whose state
   * the repair may change).
   */
  compare(maxSize: number): Promise<DraftComparison> {
    return this.serial(async () => {
      const open = this.need()
      const { changes, blobs } = await this.changes(open)
      const summary = await this.host.compare(changes)
      const before = await this.host.preview(maxSize)
      // The merged picture is drawn on a scratch engine opened from a snapshot of the document now,
      // whose change log starts there: once the person has edited since the draft opened, that
      // engine cannot take the draft (based before its log) and refuses it as stale. The picture is
      // optional; the comparison (made on the document itself, whose log reaches the draft's base)
      // and the merge stand without it.
      const after = await this.host.mergedPreview(changes, blobs, maxSize).catch(() => null)
      return { summary, before, after }
    })
  }

  /**
   * Takes the draft into the document as one undo step recorded as `origin`, and closes it. Only
   * on the person's explicit approval (the host's to ensure); never a model's call.
   */
  merge(origin: DraftOrigin): Promise<{ merged: boolean; summary: DraftSummary }> {
    return this.serial(async () => {
      const open = this.need()
      const { changes, blobs } = await this.changes(open)
      const summary = await this.host.merge(changes, blobs, origin)
      this.close()
      return { merged: true, summary }
    })
  }

  /** Drops the draft; the document is untouched. */
  discard(): Promise<DraftInfo> {
    return this.serial(async () => {
      this.close()
      return this.info()
    })
  }

  private close() {
    const open = this.current
    if (!open) return
    this.current = null
    open.engine.dispose()
    this.tell()
  }

  /** The document's editor is (again) in use: drafts may open. */
  attach() {
    this.closed = false
  }

  /** The document closed: the draft goes with it (drafts are local, section 7d). */
  dispose() {
    this.closed = true
    const open = this.current
    this.current = null
    open?.engine.dispose()
  }
}
