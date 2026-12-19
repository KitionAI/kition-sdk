/**
 * The development host's templates (`KitTemplates 1.0` section 5; Kit UI protocol section 7k): the
 * host services `template.list`, `template.read` and `template.save`, served from the page's
 * `templates` option and from what the kit saved as templates in this page, so a kit can try its
 * New dialog and Save as Template locally. A template is a file of the kit's package (`url`) or
 * bytes. Saving is confirmed as a host confirms it (UI-V5): by the person in a name dialog, or in an
 * automated browser by `saveAnswer`; a declined save is `cancelled`.
 */
import { KitRpcError, type KitTemplateEntry } from '@kition/kit-host'

/** A template the development host lists: an entry of `template.list`, and where its bytes are. */
export type DevTemplate = KitTemplateEntry & ({ url: string } | { bytes: ArrayBuffer })

/** A template the kit saved through `template.save`. */
export type DevSavedTemplate = { id: string; name: string; bytes: ArrayBuffer }

const refuse = (reason: 'not-found' | 'cancelled' | 'failed', message: string): never => {
  throw new KitRpcError(-32000, message, { reason })
}

export class DevTemplates {
  /** The templates listed, the page's first, then the saved ones; change it to list others. */
  readonly entries: DevTemplate[]
  /** Every template the kit saved, in order. */
  readonly saved: DevSavedTemplate[] = []
  /** Every template request the kit sent, in order. */
  readonly requests: Array<{ service: 'template.list' | 'template.read' | 'template.save'; params: unknown }> = []
  /** What an unattended confirmation answers: `false` plays a person who declined. */
  saveAnswer = true

  constructor(
    templates: readonly DevTemplate[],
    private readonly options: { fetch?: (url: string) => Promise<Response>; confirm?: (name: string) => Promise<string | null> } = {},
  ) {
    this.entries = [...templates]
  }

  /** `template.list`: every template, as entries (the host's order). */
  list() {
    this.requests.push({ service: 'template.list', params: {} })
    return { templates: this.entries.map(({ id, name, thumbnail, category }) => ({ id, name, ...(thumbnail !== undefined ? { thumbnail } : {}), ...(category !== undefined ? { category } : {}) })) }
  }

  /** `template.read`: the template's name and bytes; an unknown id is `not-found`. */
  async read({ id }: { id: string }) {
    this.requests.push({ service: 'template.read', params: { id } })
    const template = this.entries.find((entry) => entry.id === id)
    if (!template) return refuse('not-found', `there is no template ${id}`)
    if ('bytes' in template) return { name: nameOf(template), bytes: template.bytes.slice(0) }
    const response = await (this.options.fetch ?? fetch)(template.url).catch(() => null)
    if (!response?.ok) return refuse('failed', `the template ${id} did not load from ${template.url}`)
    return { name: nameOf(template), bytes: await response.arrayBuffer() }
  }

  /** `template.save`: confirmed first (the name is a suggestion); answers the new id, or `cancelled`. */
  async save({ name, bytes }: { name: string; bytes: ArrayBuffer }) {
    this.requests.push({ service: 'template.save', params: { name, size: bytes.byteLength } })
    const chosen = this.options.confirm ? await this.options.confirm(name) : this.saveAnswer ? name : null
    if (!chosen) return refuse('cancelled', 'the person did not save the template')
    const id = `saved-${this.saved.length + 1}`
    this.saved.push({ id, name: chosen, bytes: bytes.slice(0) })
    this.entries.push({ id, name: chosen, bytes: bytes.slice(0) })
    return { id }
  }

  /** The three services, for `mountKit`'s `handlers.services`. */
  services() {
    return {
      'template.list': () => this.list(),
      'template.read': (params: { id: string }) => this.read(params),
      'template.save': (params: { name: string; bytes: ArrayBuffer }) => this.save(params),
    }
  }
}

/** The file name `template.read` answers: the entry's name when it has an extension, else the last segment of its URL. */
function nameOf(template: DevTemplate) {
  if (/\.[^.]+$/.test(template.name) || 'bytes' in template) return template.name
  const segment = decodeURIComponent(template.url.split(/[?#]/)[0]!.split('/').pop() ?? '')
  return segment || template.name
}
