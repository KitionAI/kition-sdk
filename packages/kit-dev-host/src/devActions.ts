/**
 * Kition Desktop's host actions in the development host (`KitHostActions 1.0`, Kition platform
 * `docs/platform/sets/host-actions.md`). A browser has what a web page has: by default the host
 * offers only `policy.preferences` (empty, or the `policy` the page gives), and the kit falls back
 * for the rest as it does in any browser (printing through `files/print`, no mail, no scanning, no
 * conversion, no signing). With `hostActions` (or `?host-actions=1`, or a list of ids) it offers the
 * others for a kit's flow tests, answered from `script`'s queue per id, else as a desktop with one
 * printer, no identities and no scanners would: a development printer that records each job, mail
 * that records each message, `document.beforeClose` kept in `beforeClose`.
 */
import { KITION_HOST_ACTIONS, KitRpcError, type KitActionErrorReason, type KitActionResult, type KitionHostActionId } from '@kition/kit-host'

/** What a scripted host action answers next: an answer (`done` and the action's fields), a refusal, or a function of the params. */
export type ScriptedHostAction = KitActionResult | { refuse: KitActionErrorReason } | ((params: Record<string, unknown>) => KitActionResult | { refuse: KitActionErrorReason } | Promise<KitActionResult | { refuse: KitActionErrorReason }>)

/** The development printer every unscripted `print.printers` lists. */
export const DEV_PRINTER = { id: 'dev-printer', name: 'Development printer', default: true }

const DEV_PRINTER_OPTIONS = {
  papers: [
    { id: 'A4', name: 'A4' },
    { id: 'Letter', name: 'Letter' },
  ],
  trays: [{ id: 'auto', name: 'Automatic' }],
  duplex: ['none', 'long-edge', 'short-edge'],
  color: true,
  defaults: { paper: 'A4', tray: 'auto', duplex: 'none', grayscale: false },
}

/** The ids `?host-actions=` names: `1` (or `all`) for every one, else a comma list; unknown ids are dropped. */
export function hostActionsParam(param: string | null): KitionHostActionId[] {
  if (!param) return []
  if (param === '1' || param === 'all') return [...KITION_HOST_ACTIONS]
  return param
    .split(',')
    .map((id) => id.trim())
    .filter((id): id is KitionHostActionId => (KITION_HOST_ACTIONS as readonly string[]).includes(id))
}

const size = (value: unknown) => (Object.prototype.toString.call(value) === '[object ArrayBuffer]' ? (value as ArrayBuffer).byteLength : 0)

export class DevHostActions {
  /** Every `host/action` the editor sent to an action offered here, in order. */
  readonly requests: Array<{ id: KitionHostActionId; params: Record<string, unknown> }> = []
  /** Every unscripted `print.submit`: the printer, title, the PDF's size, and the settings. */
  readonly printJobs: Array<{ printer: string; title: string; size: number; settings: Record<string, unknown> }> = []
  /** Every unscripted `mail.send`: the attachment's name and size, subject and addresses. */
  readonly mails: Array<{ name: string; size: number; subject?: string; to?: string[] }> = []
  /** The command `document.beforeClose` named last (none: withdrawn or never named). */
  beforeClose: { command: string; params: Record<string, unknown> } | null = null
  private readonly queued = new Map<KitionHostActionId, ScriptedHostAction[]>()

  constructor(
    /** The actions offered (listed as `action:<id>`). */
    readonly served: readonly KitionHostActionId[],
    private readonly policy: { preferences: Record<string, unknown>; locked: string[] } = { preferences: {}, locked: [] },
  ) {}

  /** Queues the next answers of `id`, one per request. */
  script(id: KitionHostActionId, ...answers: ScriptedHostAction[]) {
    this.queued.set(id, [...(this.queued.get(id) ?? []), ...answers])
  }

  /** The `actions` handlers for `mountKit`, one per offered id. */
  handlers(): Record<string, (params: Record<string, unknown>) => Promise<KitActionResult>> {
    return Object.fromEntries(this.served.map((id) => [id, (params: Record<string, unknown>) => this.run(id, params)]))
  }

  private async run(id: KitionHostActionId, params: Record<string, unknown>): Promise<KitActionResult> {
    this.requests.push({ id, params })
    const next = this.queued.get(id)?.shift()
    const answer = next === undefined ? this.unscripted(id, params) : typeof next === 'function' ? await next(params) : next
    if ('refuse' in answer && typeof answer.refuse === 'string') throw new KitRpcError(-32000, `the development host refused ${id}: ${answer.refuse}`, { reason: answer.refuse })
    return answer as KitActionResult
  }

  /** What a desktop with one printer, no identities and no scanners answers. */
  private unscripted(id: KitionHostActionId, params: Record<string, unknown>): KitActionResult | { refuse: KitActionErrorReason } {
    switch (id) {
      case 'policy.preferences':
        return { done: true, preferences: structuredClone(this.policy.preferences), locked: [...this.policy.locked] }
      case 'print.printers':
        return { done: true, printers: [{ ...DEV_PRINTER }] }
      case 'print.options':
        return params.printer === DEV_PRINTER.id ? { done: true, options: structuredClone(DEV_PRINTER_OPTIONS) } : { refuse: 'not-found' }
      case 'print.submit': {
        const { bytes, printer, title, ...settings } = params
        if (printer !== DEV_PRINTER.id) return { refuse: 'not-found' }
        if (!size(bytes)) return { refuse: 'not-allowed' }
        this.printJobs.push({ printer, title: typeof title === 'string' ? title : '', size: size(bytes), settings })
        return { done: true, job: `dev-${this.printJobs.length}` }
      }
      case 'document.beforeClose':
        if (params.command === null) this.beforeClose = null
        else if (typeof params.command === 'string' && params.command) this.beforeClose = { command: params.command, params: params.params && typeof params.params === 'object' ? (params.params as Record<string, unknown>) : {} }
        else return { refuse: 'not-allowed' }
        return { done: true }
      case 'sign.identities':
        return { done: true, identities: [] }
      case 'sign.digest':
        return { refuse: 'not-found' }
      case 'mail.send': {
        if (!size(params.bytes) || typeof params.name !== 'string') return { refuse: 'not-allowed' }
        this.mails.push({ name: params.name, size: size(params.bytes), ...(typeof params.subject === 'string' ? { subject: params.subject } : {}), ...(Array.isArray(params.to) ? { to: params.to as string[] } : {}) })
        return { done: true }
      }
      case 'scan.scanners':
        return { done: true, scanners: [] }
      case 'scan.acquire':
        return { done: false, images: [] }
      case 'convert.toPdf':
        return { done: false, files: [] }
    }
  }
}
