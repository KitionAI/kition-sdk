/**
 * File output for every kit (KitCommon 1.0, CM-F): Tessera's `ExportDialog` connected to the kit's
 * `file.export`, its manifest's `exports`, the host and the notices. The kit supplies data only:
 * its scopes, a preview, and overrides of the fields the command's parameter schema gives.
 *
 * - The formats are the manifest's `exports` (CM-F4); the fields are `file.export`'s parameters
 *   (CM-F7): their schema decides the control (`scale` the scale row, `quality` a slider,
 *   `background` a colour, sent as a colour object `{ rgb: "#RRGGBB" }` or `"transparent"`, a boolean a check box, an `enum` a choice, a number a number field),
 *   and a parameter's description names the formats it applies to (`Formats: png, jpg.`, CM-F3).
 * - Export calls `file.export` once per file, without `path`, and writes the bytes it answers
 *   beside the document (`host.exportFile`), or where the person chose through the host's save
 *   dialog (CM-F11); then one notice, "Exported {name}", with Show when the host can reveal
 *   files (CM-F12). A failure stays in the dialog with its values.
 * - Long exports (CM-F5, CM-F13): `file.export` answers `{ "job": <id> }` instead of the file, and
 *   the editor asks the engine `exportStep(job, ms)` until it answers `finished` (each answer
 *   `{ finished, progress?, phrase?, result?, error? }`, `progress` from 0 to 1, `result` the
 *   answer a short export gives); Stop calls `exportCancel(job)`. A kit whose export does not fit
 *   passes `run`, which gets the same progress callback and an `AbortSignal`.
 * - The last values are kept per kit and offered next time (CM-F10), each number within the limits
 *   its field has now (`withinLimits`): the values shown are those exported.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FileOutputIcon } from '@kition/tessera/icons/react'
import { ExportDialog, IconButton, readKitStore, toast, writeKitStore, type ExportDialogProps, type ExportField, type ExportFormat, type ExportPreview, type ExportScope, type ExportState, type ExportValue } from '@kition/tessera/ui'
import type { KitFileStat } from '@kition/kit-ui-protocol'
import { useKitEditor, type KitEditor } from './editor'
import type { KitCommand } from './engine/kitModule'
import { colorCss, rgbColor, type Color } from './color'
import { extensionOf } from './files'
import { outputsOf } from './fileParams'
import { useUi } from './uiContext'

/** How far a long export is (CM-F5): the fraction done, from 0 to 1 (`null` when unknown), and a phrase for the step. */
export type ExportProgress = { fraction: number | null; phrase?: string }

/** A file an export made: its name (with the extension), its bytes, its type, and what of the document it does not hold, in the kit's words. */
export type ExportedFile = { name: string; bytes: Uint8Array; mime?: string; warnings?: readonly string[] }

/** What one step of a long export answers (`exportStep(job, ms)`, CM-F5). */
export type ExportJobReport = { finished: boolean; progress?: number | null; phrase?: string; result?: unknown; error?: string | null }

/**
 * Runs an export in a kit's own way: `params` are `file.export`'s (the dialog's values, by name);
 * report progress through `progress`, stop when `signal` aborts (throw its reason), and answer
 * the files. The editor writes them and shows the notice.
 */
export type ExportRun = (params: Record<string, unknown>, context: { signal: AbortSignal; progress: (progress: ExportProgress) => void; editor: KitEditor }) => Promise<ExportedFile[]>

/** A scope of the kit (the whole file, the current page, the selection, a range: CM-F8), and the parameters it adds. */
export type ExportScopeOption = ExportScope & {
  /** The formats this scope is offered for (the whole document only for a format that holds several pages); absent: every format. */
  formats?: readonly string[]
  /** The parameters of this scope (`{ pages: '3' }`, `{ ids: [...] }`). A `range` scope adds `pages` itself. */
  params?: () => Record<string, unknown>
}

/** Whether `scope` is the whole document: one that adds nothing to the export, or the pages from the first on (`1-12`, `all`). */
function wholeDocument(scope: ExportScopeOption): boolean {
  const { pages = 'all', ...others } = scope.params?.() ?? {}
  return !scope.range && Object.keys(others).length === 0 && /^(all|1-\d+)$/.test(String(pages))
}

export type ExportOptions = {
  /** The kit's scopes, in order, named with its own nouns; none: no scope row. */
  scopes?: readonly ExportScopeOption[]
  /** The scope chosen the first time; the first scope by default. */
  /** The scope chosen the first time (before the person chose one): an id, or a function of the moment (the selection). */
  defaultScope?: string | (() => string | undefined)
  /** Buttons beside Export (a render queue's "Add to Queue"), given the format, the scope and the values. */
  extraActions?: ExportDialogProps['extraActions']
  /**
   * Values per format, applied when the dialog opens on that format or the person picks it, for the
   * parameters it has no value for (the person's last values go first); and a choice value the
   * format's field does not offer goes back to its default.
   */
  formatDefaults?: ExportDialogProps['formatDefaults']
  /** Named sizes for the combined width and height control. */
  sizePresets?: Extract<ExportField, { kind: 'size' }>['presets']
  /** A picture of the result for the values (with its pixel and byte size), beside the rows. */
  preview?: (value: ExportValue, scope: string | undefined) => ExportPreview | undefined
  /**
   * Overrides of the fields made from `file.export`'s schema, by parameter name: a partial field
   * merged over the one made (a label, a unit, `ppi`), a whole field (with `kind`) for a parameter
   * the schema alone does not draw, or `null` to leave the parameter out. Or a function of the
   * values, the scope and the fields made, answering the fields to show.
   */
  fields?: Readonly<Record<string, Partial<ExportField> | null>> | ((value: ExportValue, scope: string | undefined, made: readonly ExportField[]) => readonly ExportField[])
  /** The document's resolution at `1×`, in ppi, for a kit whose documents have a physical size: the scale row shows the resolution too (CM-F14). */
  ppi?: number
  /** What the person reads for a format (`{ png: 'PNG image' }`); its extension in capitals by default. */
  formatLabels?: Readonly<Record<string, string>>
  /** The file's name without its extension; the document's by default. */
  baseName?: (value: ExportValue, scope: string | undefined) => string
  /** Whether these dialog values and scope write several files (for example a frame sequence). Choose then picks a folder. */
  multipleFiles?: (value: ExportValue, scope: string | undefined) => boolean
  /** Runs the export in the kit's own way (a kit whose engine is not asked step by step). */
  run?: ExportRun
}

/** Parameters the dialog fills from its own rows, never from a field: the format, the scope and the destination. */
const ROW_PARAMETERS = new Set(['format', 'path', 'pages', 'ids'])
/** How long one `exportStep` may work before it answers, ms. */
const EXPORT_STEP_MS = 150
/** The kit store key of the last values (CM-F10). */
const STORE_NAME = 'export'

/**
 * The formats a parameter applies to (CM-F3), from its description: a sentence `Formats: png, jpg.`
 * at its start or after another sentence; `null` when it names none (every format).
 */
export function parameterFormats(description: unknown): string[] | null {
  const match = typeof description === 'string' ? description.match(/(?:^|[.;]\s+)Formats:\s*([A-Za-z0-9]+(?:\s*,\s*[A-Za-z0-9]+)*)/) : null
  return match ? match[1].split(',').map((item) => item.trim().toLowerCase()) : null
}

type SchemaNode = { type?: string; title?: string; description?: string; enum?: unknown[]; minimum?: number; maximum?: number; default?: unknown; required?: boolean }

const humanize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (first) => first.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (_, letter: string) => ` ${letter.toLowerCase()}`)

/**
 * The export dialog's fields from `file.export`'s parameter schema (CM-F7): one per parameter the
 * dialog can draw, in the schema's order, limited to the formats of `exports`. `dpi` without
 * `scale` shows as the scale row (with `ppi`), and `scale` written as `dpi` on export.
 */
export function exportFields(command: Pick<KitCommand, 'schema'> | undefined, options: { formats: readonly string[]; overrides?: Readonly<Record<string, Partial<ExportField> | null>>; sizePresets?: ExportOptions['sizePresets']; ppi?: number; phrase?: (english: string) => string }): ExportField[] {
  const schema = (command?.schema ?? {}) as Record<string, SchemaNode>
  const phrase = options.phrase ?? ((english: string) => english)
  const fields: ExportField[] = []
  const numeric = (node: SchemaNode | undefined) => node?.type === 'number' || node?.type === 'integer'
  // `width` and `height` together are one size field, its two values linked (Tessera's `size`).
  const appliesTo = (node: SchemaNode | undefined, format: string) => parameterFormats(node?.description)?.includes(format) ?? true
  const sized = numeric(schema.width) && numeric(schema.height) && options.formats.every(format => appliesTo(schema.width, format) === appliesTo(schema.height, format))
  for (const [name, node] of Object.entries(schema)) {
    if (ROW_PARAMETERS.has(name) || !node || typeof node !== 'object') continue
    if (name === 'dpi' && 'scale' in schema) continue
    if (sized && name === 'height') continue
    const named = parameterFormats(node.description)
    const formats = named ? named.filter((format) => options.formats.includes(format)) : undefined
    if (formats && !formats.length) continue
    if (sized && name === 'width') {
      const both = { width: schema.width!.default, height: schema.height!.default }
      const override = options.overrides?.size
      if (override === null) continue
      const made: ExportField = {
        name: 'size', label: phrase('Size'), kind: 'size', widthName: 'width', heightName: 'height',
        ...(formats ? { formats } : {}),
        ...(options.sizePresets ? { presets: options.sizePresets } : {}),
        ...(both.width !== undefined && both.height !== undefined ? { default: both } : {}),
        ...(node.minimum !== undefined ? { min: node.minimum } : {}),
        ...(node.maximum !== undefined ? { max: node.maximum } : {}),
      }
      fields.push(override ? ({ ...made, ...override } as ExportField) : made)
      continue
    }
    const base = { name: name === 'dpi' ? 'scale' : name, label: phrase(node.title ?? humanize(name === 'dpi' ? 'scale' : name)), ...(formats ? { formats } : {}), ...(node.default !== undefined ? { default: node.default } : {}) }
    // `dpi` is drawn as the scale it is of the document's resolution, its limits and its default too.
    const per = name === 'dpi' ? (options.ppi ?? 72) : 1
    const limits = { ...(node.minimum !== undefined ? { min: node.minimum / per } : {}), ...(node.maximum !== undefined ? { max: node.maximum / per } : {}) }
    let field: ExportField | null = null
    if ((name === 'scale' || name === 'dpi') && (node.type === 'number' || node.type === 'integer')) field = { ...base, kind: 'scale', ...(options.ppi ? { ppi: options.ppi } : {}), ...(typeof node.default === 'number' ? { default: node.default / per } : {}), ...limits }
    else if (name === 'quality' && (node.type === 'integer' || node.type === 'number')) field = { ...base, kind: 'slider', ...limits }
    // A boolean `background` (a white page or none) is a check box, not a colour.
    else if (name === 'background' && node.type !== 'boolean') field = { ...base, kind: 'color' }
    // A boolean without a default may be left unset: the engine's own default then holds.
    else if (node.type === 'boolean') field = { ...base, kind: 'boolean', ...(node.default === undefined ? { optional: true } : {}) }
    // A choice of strings or numbers (a frame rate): the dialog holds them as text, `exportParams` gives numbers back.
    else if (Array.isArray(node.enum) && node.enum.every((value) => typeof value === 'string' || typeof value === 'number')) field = { ...base, ...(node.default !== undefined ? { default: String(node.default) } : {}), kind: 'choice', options: node.enum.map((value) => ({ value: String(value), label: typeof value === 'number' ? String(value) : phrase(humanize(value as string)) })) }
    // A number with no default and not required may be emptied: the engine's own default holds.
    else if (numeric(node)) field = { ...base, kind: 'number', ...limits, ...(node.type === 'integer' ? { step: 1 } : {}), ...(node.default === undefined && node.required !== true ? { clearable: true } : {}) }
    else if (node.type === 'string') field = { ...base, kind: 'text' }
    const override = options.overrides?.[base.name]
    if (override === null) continue
    // An override with a `kind` adds a field for any parameter, one the schema alone does not draw too.
    if (!field && !(override && 'kind' in override)) continue
    const made = override ? ({ ...(field ?? base), ...override } as ExportField) : field!
    fields.push(made.kind === 'color' ? shownColor(made) : made)
  }
  return fields
}

/**
 * A colour field as the dialog shows it: a default given as a colour object (`{ rgb: "#RRGGBB" }`,
 * the form kits declare and answer colours in) becomes the `#RRGGBB` the dialog holds; one the
 * dialog cannot show (a theme slot) is left out.
 */
function shownColor(field: ExportField & { kind: 'color' }): ExportField {
  const given = field.default
  if (given === undefined || typeof given === 'string') return field
  const css = given && typeof given === 'object' ? colorCss(given as Color) : undefined
  const { default: _left, ...rest } = field
  return css ? { ...rest, default: css } : rest
}

/** A colour field's value as `file.export` takes it: `#RRGGBB` as a colour object; `transparent` and a colour object as they are. */
function sentColor(value: unknown): unknown {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? rgbColor(value) : value
}

/**
 * `file.export`'s parameters for the dialog's values (CM-F7): the format, the scope's parameters,
 * and each field's value that applies to the format; `scale` becomes `dpi` (scale × ppi) for a
 * command that takes `dpi` and not `scale`.
 */
export function exportParams(value: ExportValue, options: { fields: readonly ExportField[]; scope?: ExportScopeOption; command?: Pick<KitCommand, 'schema'>; ppi?: number }): Record<string, unknown> {
  const params: Record<string, unknown> = {}
  if (options.scope?.range && typeof value.pages === 'string' && value.pages.trim()) params.pages = value.pages.trim()
  Object.assign(params, options.scope?.params?.(), { format: value.format })
  // What the dialog shows is what it sends: a field's value, or the default it shows (CM-F7),
  // but nothing for an optional field left unset.
  const schema = (options.command?.schema ?? {}) as Record<string, SchemaNode>
  for (const field of options.fields) {
    if (field.formats && !field.formats.includes(value.format)) continue
    if (field.kind === 'size') {
      const names = [field.widthName ?? 'width', field.heightName ?? 'height'] as const
      const shown = (field.default ?? {}) as { width?: unknown; height?: unknown }
      names.forEach((name, index) => {
        const given = value[name] ?? (index === 0 ? shown.width : shown.height)
        if (given !== undefined && given !== null && given !== '') params[name] = given
      })
      continue
    }
    const given = value[field.name]
    if (given !== undefined && given !== null && given !== '') params[field.name] = given
    else if (field.default !== undefined && !(field.kind === 'boolean' && field.optional)) params[field.name] = field.default
    // A colour goes as a colour object (`{ rgb: "#RRGGBB" }`), never as a bare `#RRGGBB`.
    if (field.kind === 'color' && field.name in params) params[field.name] = sentColor(params[field.name])
    // A choice of numbers goes back as the number it is.
    const values = schema[field.name]?.enum
    if (field.kind === 'choice' && field.name in params && Array.isArray(values)) params[field.name] = values.find((item) => String(item) === String(params[field.name])) ?? params[field.name]
  }
  if ('scale' in params && !('scale' in schema) && 'dpi' in schema) {
    params.dpi = Number(params.scale) * (options.ppi ?? 72)
    delete params.scale
  }
  // A kit can supply fields and scope parameters itself. Enforce CM-F3 on their command names too.
  if (options.command?.schema) {
    for (const name of Object.keys(params)) {
      if (name === 'format') continue
      const node = schema[name]
      const formats = parameterFormats(node?.description)
      if (name === 'path' || !node || (formats && !formats.includes(value.format))) delete params[name]
    }
  }
  return params
}

/** `entry` within a field's limits (the dialog's own where the field names none); `undefined` for a field that holds no number. */
function limited(field: ExportField, entry: number): number | undefined {
  const within = (min: number, max: number, number = entry) => Math.min(max, Math.max(min, number))
  switch (field.kind) {
    case 'number': return within(field.min ?? -Infinity, field.max ?? Infinity)
    case 'scale': return within(field.min ?? 0.01, field.max ?? 32)
    case 'size': return within(field.min ?? 1, field.max ?? 100000, Math.round(entry))
    case 'slider': {
      const [min, max, step] = [field.min ?? 0, field.max ?? 100, field.step && field.step > 0 ? field.step : 1]
      // On a step: the last one before the limit, where the limit is none itself. The dialog refuses any other value.
      const last = Math.floor(Number(((max - min) / step).toFixed(10)))
      return Number((min + Math.min(last, Math.max(0, Math.round((entry - min) / step))) * step).toFixed(10))
    }
    default: return undefined
  }
}

/**
 * `value` with every number inside its field's limits: one kept from another document's export, or
 * typed before the limit fell, comes to the limit, and what is no number leaves its field to the
 * default. The dialog would go on showing such a value and export the default in its place. A size
 * over the limit keeps its proportions. `fieldsFor` is asked again after a change, since a kit's
 * fields may depend on the values. Answers `value` itself when nothing is outside.
 */
export function withinLimits(value: ExportValue, fieldsFor: (value: ExportValue) => readonly ExportField[]): ExportValue {
  let held = value
  // Not without end, should a kit's limits chase each other.
  for (let round = 0; round < 8; round += 1) {
    const fields = fieldsFor(held)
    const next: ExportValue = { ...held }
    for (const field of fields) {
      if (field.formats && !field.formats.includes(held.format)) continue
      const names = field.kind === 'size' ? [field.widthName ?? 'width', field.heightName ?? 'height'] : [field.name]
      const sides = names.map((name) => held[name])
      const over = field.kind === 'size' && field.linked !== false && sides.every((side) => typeof side === 'number' && side > 0) ? Math.min(1, (field.max ?? 100000) / Math.max(...(sides as number[]))) : 1
      names.forEach((name, index) => {
        const entry = sides[index]
        if (entry === undefined || entry === null || entry === '') return
        const kept = limited(field, typeof entry === 'number' && Number.isFinite(entry) ? entry * over : NaN)
        if (kept === undefined || kept === entry) return
        if (Number.isNaN(kept)) delete next[name]
        else next[name] = kept
      })
    }
    if (Object.keys(held).every((name) => Object.is(next[name], held[name]))) return held
    held = next
  }
  return held
}

function fromBase64(text: string) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** What an answer, or one output of it, says its file does not hold (`warnings`, the agent set's A30). */
const warningsOf = (answer: object): string[] => {
  const { warnings } = answer as { warnings?: unknown }
  return Array.isArray(warnings) ? warnings.filter((text): text is string => typeof text === 'string' && text !== '') : []
}

const DATA_FIELDS = ['data', 'base64', 'dataBase64', 'bytes']

/**
 * The files an answer of `file.export` holds: the engine's outputs (E16, taken with `takeOutput`),
 * or one file's bytes in base64 under `dataField` (the manifest's `agent.export.data`) or a usual name.
 * The answer's own `warnings` are the first file's.
 */
export async function exportedFiles(answer: unknown, options: { format: string; baseName: string; dataField?: string | null; takeOutput?: (id: string) => Promise<Uint8Array> }): Promise<ExportedFile[]> {
  const record = (answer && typeof answer === 'object' ? answer : {}) as Record<string, unknown>
  const outputs = outputsOf(JSON.stringify(record))
  if (outputs.length) {
    if (!options.takeOutput) throw new Error('the export answered outputs, and the engine cannot hand them over')
    const files: ExportedFile[] = []
    for (const [index, output] of outputs.entries()) {
      const warnings = [...(index === 0 ? warningsOf(record) : []), ...warningsOf(output)]
      files.push({ name: output.suggestedName, bytes: await options.takeOutput(output.id), ...(output.mime ? { mime: output.mime } : {}), ...(warnings.length ? { warnings } : {}) })
    }
    return files
  }
  const field = [options.dataField, ...DATA_FIELDS].find((name): name is string => !!name && typeof record[name] === 'string')
  if (!field) throw new Error('the export answered no file')
  const extension = typeof record.extension === 'string' && record.extension ? record.extension : options.format
  const name = typeof record.name === 'string' && record.name ? record.name : [options.baseName, extension].filter(Boolean).join('.')
  const warnings = warningsOf(record)
  return [{ name, bytes: fromBase64(record[field] as string), ...(typeof record.mime === 'string' ? { mime: record.mime } : {}), ...(warnings.length ? { warnings } : {}) }]
}

const abortError = () => new DOMException('The export was stopped', 'AbortError')
const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'
const reasonOf = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error:\s*/, '')
}

/**
 * Runs `file.export` once in the engine and answers the files: a short export's answer at once, a
 * long one's (`{ job }`) through `exportStep` with progress, stopped by `exportCancel` (CM-F5).
 */
async function runEngineExport(editor: KitEditor, params: Record<string, unknown>, context: { signal: AbortSignal; progress: (progress: ExportProgress) => void; baseName: string }): Promise<ExportedFile[]> {
  const doc = editor.session.doc
  if (!doc) throw new Error('the document is not open')
  const text = await editor.session.run('file.export', params)
  if (text === null) throw new Error('the export did not run')
  let answer = JSON.parse(text) as Record<string, unknown>
  if (answer && (typeof answer.job === 'number' || typeof answer.job === 'string')) {
    const job = answer.job
    let report: ExportJobReport
    do {
      if (context.signal.aborted) {
        await doc.invoke('exportCancel', job).catch(() => undefined)
        throw abortError()
      }
      const step = await doc.invoke<string | ExportJobReport>('exportStep', job, EXPORT_STEP_MS)
      report = (typeof step === 'string' ? JSON.parse(step) : step) as ExportJobReport
      context.progress({ fraction: typeof report.progress === 'number' ? report.progress : null, ...(report.phrase ? { phrase: report.phrase } : {}) })
    } while (!report.finished)
    if (context.signal.aborted) throw abortError()
    if (report.error) throw new Error(report.error)
    answer = (typeof report.result === 'string' ? JSON.parse(report.result) : report.result) as Record<string, unknown>
  }
  return exportedFiles(answer, { format: String(params.format), baseName: context.baseName, dataField: editor.host.exportData, takeOutput: (id) => doc.takeOutput(id) })
}

/** Where the person chose to write (CM-F11): a file for one, a folder for several; null: beside the document. */
type Destination = { kind: 'file' | 'folder'; stat: KitFileStat } | null

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '')
const documentBase = (path: string) => (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '') || 'Untitled'

type WrittenFile = { name: string; reveal: { path: string } | { handle: string }; warnings?: readonly string[] }

/** Write the bytes from an export or a working-format copy to the host's destination. */
export async function writeExportedFiles(host: KitEditor['host'], files: readonly ExportedFile[], destination: Destination): Promise<WrittenFile[]> {
  const written: WrittenFile[] = []
  for (const [index, file] of files.entries()) {
    const warned = file.warnings?.length ? { warnings: file.warnings } : {}
    const picked = destination?.kind === 'file' && index === 0 ? destination.stat : null
    if (picked || destination?.kind === 'folder' || host.kitFiles?.served) {
      const mime = file.mime ?? host.exports?.find((entry) => entry.extension.toLowerCase() === extensionOf(file.name))?.mime
      const target = picked ?? await host.kitFiles.create(file.name, {
        ...(mime ? { mime } : {}),
        ...(destination?.kind === 'folder' ? { folder: destination.stat.handle } : {}),
      })
      const expected = picked?.rights.includes('write') ? picked.version : null
      await host.kitFiles.write(target.handle, file.bytes, expected != null ? { expected } : undefined)
      written.push({ name: target.name, reveal: { handle: target.handle }, ...warned })
    } else {
      const path = await host.exportFile(folderOf(host.init.document.path) + file.name, file.bytes)
      written.push({ name: path.split('/').pop() ?? path, reveal: { path }, ...warned })
    }
  }
  return written
}

/** How many warnings the notice of an export lists. */
const WARNINGS_SHOWN = 3
/** How long that notice shows, ms: there is more to read than a name. */
const WARNINGS_MS = 10_000

/** One notice for the files written, with what they do not hold: a warning of one file of several comes after its name. */
export function notifyWritten(editor: KitEditor, files: WrittenFile[], label = 'exported', folder?: KitFileStat) {
  const first = files[0]
  const { host, t } = editor
  const target = folder ? { handle: folder.handle } : first.reveal
  const show = host.kitFiles?.canReveal ? { action: { label: t('exportShow'), onClick: () => void host.kitFiles.reveal(target).catch(() => undefined) } } : {}
  const warnings = [...new Set(files.flatMap((file) => (file.warnings ?? []).map((text) => (files.length > 1 ? `${file.name}: ${text}` : text))))]
  const title = files.length === 1 ? t(label, { name: first.name }) : t('exportedMany', { count: files.length })
  if (!warnings.length) return void toast.success(title, { ...show, description: folder?.name })
  const listed = warnings.slice(0, WARNINGS_SHOWN)
  toast.warning(title, { ...show, description: [folder?.name, ...listed, ...(warnings.length > listed.length ? ['…'] : [])].filter(Boolean).join(' · '), duration: WARNINGS_MS })
}

/** The last values per kit (CM-F10), as stored: a format, the scope, and the field values. */
function readStored(kit: string): { value: ExportValue; scope?: string } | undefined {
  return readKitStore(kit, STORE_NAME, (raw) => {
    const record = raw as { value?: { format?: unknown }; scope?: unknown } | null
    return record && record.value && typeof record.value.format === 'string' ? { value: record.value as ExportValue, ...(typeof record.scope === 'string' ? { scope: record.scope } : {}) } : undefined
  })
}

export type ExportController = {
  /** Whether the kit exports here: the manifest has `exports`, the engine `file.export`, and the host neither hides nor forbids it. */
  available: boolean
  /**
   * Opens the export dialog (`file.export` without parameters, Mod+Shift+E, the entries of CM-F9),
   * with the last values; `format`, `scope` and `values` start it elsewhere (a menu row "Export as
   * GIF…").
   */
  open: (start?: { format?: string; scope?: string; values?: Record<string, unknown> }) => void
  close: () => void
  isOpen: boolean
  /** The dialog, while it is open: render it once, anywhere in the editor. */
  dialog: ReactNode
}

/**
 * The export dialog of the kit (KitCommon CM-F), for an editor inside `KitEditorProvider`. The
 * editor frame uses it already (its export button, Mod+Shift+E, File ▸ Export…): a kit in
 * `EditorFrame` passes its options as `exportOptions`, and calls it itself only without the frame.
 */
export function useExport(options: ExportOptions = {}): ExportController {
  const editor = useKitEditor()
  const ui = useUi()
  const { host, t, phrase } = editor
  const kit = host.kit?.id ?? 'kit'
  const exports = useMemo(() => host.exports ?? [], [host])
  const command = editor.byId.get('file.export')
  const state = ui.state('command:file.export')
  const available = exports.length > 0 && command !== undefined && !state.hidden && host.permissions?.export !== false

  const latest = useRef(options)
  latest.current = options
  const formats = useMemo<ExportFormat[]>(() => {
    const labels = options.formatLabels ?? {}
    return exports.map((entry) => {
      const extension = entry.extension.toLowerCase()
      return { id: extension, label: labels[extension] ?? extension.toUpperCase(), extension }
    })
  }, [exports, options.formatLabels])
  const overrides = typeof options.fields === 'function' ? undefined : options.fields
  const made = useMemo(() => exportFields(command, { formats: formats.map((format) => format.id), overrides, sizePresets: options.sizePresets, ppi: options.ppi, phrase }), [command, formats, overrides, options.sizePresets, options.ppi, phrase])
  const fieldsOf = options.fields
  /** The fields for these values and this scope: the kit's function of them, or the fields made. */
  const fieldsFor = useCallback((value: ExportValue, scope: string | undefined) => (typeof fieldsOf === 'function' ? fieldsOf(value, scope, made) : made), [fieldsOf, made])

  const allScopes = options.scopes ?? []
  const [isOpen, setOpen] = useState(false)
  const [entered, setValue] = useState<ExportValue>({ format: '' })
  const [scope, setScope] = useState<string | undefined>(undefined)
  // Drawn, previewed and exported alike, also when a limit falls while the dialog is open.
  const value = useMemo(() => (isOpen ? withinLimits(entered, (next) => fieldsFor(next, scope)) : entered), [entered, fieldsFor, isOpen, scope])
  const [status, setStatus] = useState<ExportState>({ status: 'idle' })
  /** The scopes offered for a format: those without `formats`, and those that name it. */
  const scopesFor = (format: string) => allScopes.filter((item) => !item.formats || item.formats.includes(format))
  const scopes = scopesFor(value.format)
  const clearedChoices = useRef(new Set<string>())
  const editedStem = useRef<string | undefined>(undefined)
  const [destination, setDestination] = useState<Destination>(null)
  const [unexpectedBatch, setUnexpectedBatch] = useState<{ value: ExportValue; scope?: string }>()
  const [stoppable, setStoppable] = useState(false)
  const running = useRef<AbortController | null>(null)
  /** The export the person stopped, for its notice (CM-F5). */
  const stopped = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  // The host hides or denies file.export while an export runs: it stops, and nothing is written.
  const refused = state.hidden || state.denied
  useEffect(() => {
    if (refused) running.current?.abort()
  }, [refused])

  const denied = state.denied || host.permissions?.export === false
  const open = useCallback((start: { format?: string; scope?: string; values?: Record<string, unknown> } = {}) => {
    if (!formats.length || denied) return
    const stored = readStored(kit)
    const known = (id: string | undefined) => (id && formats.some((item) => item.id === id) ? id : undefined)
    const format = known(start.format) ?? known(stored?.value.format) ?? formats[0].id
    const scopes = (latest.current.scopes ?? []).filter((item) => !item.formats || item.formats.includes(format))
    const kitDefault = latest.current.defaultScope
    const wanted = start.scope ?? stored?.scope ?? (typeof kitDefault === 'function' ? kitDefault() : kitDefault)
    const scope = scopes.find((item) => item.id === wanted && !item.disabled)?.id ?? scopes.find((item) => !item.disabled)?.id
    // As on a change of format: the person's last values first, then the format's defaults for what they
    // have none for, and for a choice that is not offered (any more).
    const defaults = latest.current.formatDefaults?.[format] ?? {}
    const values: ExportValue = { ...defaults, ...(stored?.value ?? {}), ...(start.values ?? {}), format }
    for (const field of fieldsFor(values, scope)) {
      const offers = (entry: unknown) => field.kind === 'choice' && field.options.some((option) => option.value === String(entry))
      if (field.kind === 'choice' && !offers(values[field.name]) && offers(defaults[field.name])) values[field.name] = defaults[field.name]
    }
    setValue(values)
    setScope(scope)
    setStatus({ status: 'idle' })
    clearedChoices.current.clear()
    editedStem.current = undefined
    setDestination(null)
    setOpen(true)
  }, [denied, fieldsFor, formats, kit])
  const close = useCallback(() => {
    running.current?.abort()
    running.current = null
    setOpen(false)
  }, [])

  const documentStem = documentBase(host.init.document.name || host.init.document.path)
  const baseName = isOpen ? options.baseName?.(value, scope) || documentStem : documentStem

  const canChoose = isOpen && available && host.kitFiles?.canPick
  const chosen = scopes.find(item => item.id === scope)
  const needsFolder = unexpectedBatch?.value === entered && unexpectedBatch.scope === scope
  // Keep a choice the dialog cleared empty when resolving the picker and the engine parameters.
  const paramsFor = (submitted: ExportValue) => {
    const fields = fieldsFor(value, scope).filter(field => {
      if (field.kind !== 'choice' || field.name in submitted) return true
      return !(field.name in value || clearedChoices.current.has(field.name))
    })
    return exportParams(submitted, { fields, scope: chosen, command, ppi: options.ppi })
  }
  const hasPerObject = command?.schema && 'perObject' in command.schema
  const pickerParams = canChoose && (hasPerObject || options.multipleFiles) ? paramsFor(value) : {}
  const perObject = hasPerObject ? pickerParams.perObject : value.perObject
  const several = canChoose && (needsFolder || perObject === true || options.multipleFiles?.({ ...pickerParams, ...value }, scope) === true)
  const saveFormat = several ? undefined : value.format
  const pickRequest = useRef(0)
  // A picked file is specific to its format. A folder can serve any multi-file export.
  useEffect(() => {
    setDestination(null)
    return () => { pickRequest.current++ }
  }, [canChoose, saveFormat])

  /** Choose… (CM-F11, CM-H1): pick during the gesture, before the engine produces the files. */
  const choose = async () => {
    const request = ++pickRequest.current
    const purpose = t('commonExport')
    try {
      const [picked] = await host.kitFiles.pick(several
        ? { purpose, mode: 'folder', accept: [] }
        : { purpose, mode: 'save', accept: [value.format], suggestedName: `${editedStem.current ?? baseName}.${value.format}` })
      if (picked && request === pickRequest.current) {
        setDestination({ kind: several ? 'folder' : 'file', stat: picked })
        setStatus(current => current.status === 'error' ? { status: 'idle' } : current)
      }
    } catch (error) {
      if (request === pickRequest.current) setStatus({ status: 'error', reason: reasonOf(error) })
    }
  }

  const exportNow = async ({ fileName, ...submitted }: ExportValue) => {
    if (running.current || !available) return
    // A blank range is no range: without `pages` the command writes the whole document, which has a
    // scope of its own. In a dialog without one, a blank range is how to export all of it.
    if (chosen?.range && !submitted.pages?.trim() && scopes.some(wholeDocument)) return setStatus({ status: 'error', reason: t('commonExportRangeBlank') })
    const controller = new AbortController()
    running.current = controller
    const params = paramsFor(submitted)
    const own = latest.current.run
    setStoppable(own !== undefined)
    setStatus({ status: 'running', progress: null })
    const progress = (now: ExportProgress) => {
      if (controller.signal.aborted) return
      setStoppable(true)
      setStatus({ status: 'running', progress: now.fraction, ...(now.phrase ? { phrase: now.phrase } : {}) })
    }
    try {
      const files = own ? await own(params, { signal: controller.signal, progress, editor }) : await runEngineExport(editor, params, { signal: controller.signal, progress, baseName })
      if (controller.signal.aborted) throw abortError()
      if (!files.length) throw new Error('the export made no file')
      if (destination?.kind === 'file' && files.length > 1) {
        setUnexpectedBatch({ value: entered, scope })
        throw new Error(t('commonExportChooseFolder'))
      }
      const named = files.map(file => {
        if (files.length === 1 && fileName) {
          // Some engines return a different output type. Keep its extension on an unedited suggestion.
          const extension = extensionOf(file.name)
          const name = !editedStem.current && extension && extension !== submitted.format ? `${baseName}.${extension}` : fileName
          return { ...file, name }
        }
        if (!editedStem.current || !fileName) return file
        const prefix = [baseName, documentStem].find(stem => file.name.startsWith(stem) && /^[. _-]/.test(file.name.slice(stem.length)))
        const suffix = prefix ? file.name.slice(prefix.length) : `-${file.name}`
        return { ...file, name: fileName.slice(0, -(submitted.format.length + 1)) + suffix }
      })
      const written = await writeExportedFiles(host, named, destination)
      writeKitStore(kit, STORE_NAME, { value: submitted, ...(scope ? { scope } : {}) })
      running.current = null
      setOpen(false)
      setStatus({ status: 'idle' })
      notifyWritten(editor, written, 'exported', destination?.kind === 'folder' ? destination.stat : undefined)
    } catch (error) {
      running.current = null
      if (isAbort(error) || controller.signal.aborted) {
        setStatus({ status: 'idle' })
        // Stopped by the person (Stop, or Escape while it runs): the dialog stays with its values,
        // and a notice says nothing was written. A close or a refusal by the host stays quiet.
        if (stopped.current === controller) toast.info(t('commonExportStopped'))
      } else setStatus({ status: 'error', reason: reasonOf(error) })
    }
  }

  /** What an export failed with is about the values it had: another value or scope clears it. */
  const clearError = () => {
    if (status.status === 'error') setStatus({ status: 'idle' })
  }

  const stop = () => {
    stopped.current = running.current
    running.current?.abort()
  }

  const dialog =
    isOpen && available ? (
      <ExportDialog
        formats={formats}
        scopes={scopes}
        scope={scope}
        onScopeChange={(next) => {
          setScope(next)
          clearError()
        }}
        fields={fieldsFor}
        formatDefaults={options.formatDefaults}
        value={value}
        onChange={(next) => {
          if (next.format !== value.format) {
            const inputs = { ...options.formatDefaults?.[next.format], ...value }
            clearedChoices.current = new Set(Object.keys(inputs).filter(name => !(name in next)))
          }
          setValue(next)
          // A scope the new format does not offer gives way to the first it does.
          const offered = scopesFor(next.format)
          if (scope !== undefined && !offered.some((item) => item.id === scope)) setScope(offered.find((item) => !item.disabled)?.id)
          clearError()
        }}
        preview={options.preview?.(value, scope)}
        destination={{
          label: destination ? destination.stat.name : t('exportDocumentFolder'),
          suggestedName: `${baseName}.${value.format}`,
          // The picked file is not the one named now: the export makes a file of that name instead. A picked folder holds any name.
          onFileNameChange: stem => {
            editedStem.current = stem
            setDestination(current => current?.kind === 'file' ? null : current)
          },
          ...(host.kitFiles?.canPick ? { onChoose: () => void choose() } : {}),
        }}
        state={status}
        exportDisabled={canChoose && needsFolder && destination?.kind !== 'folder'}
        onExport={exportNow}
        {...(status.status === 'running' && stoppable ? { onStop: stop } : {})}
        onClose={close}
        {...(options.extraActions ? { extraActions: options.extraActions } : {})}
        uiId="command:file.export"
        testId={`${editor.testId}-export-dialog`}
      />
    ) : null

  return { available, open, close, isOpen, dialog }
}

/** The export button of the top bar (CM-F9): the icon `file-output`, "Export…"; it opens the dialog `onClick` names. */
export function ExportButton({ onClick, testId }: { onClick: () => void; testId?: string }) {
  const editor = useKitEditor()
  const state = useUi().state('command:file.export')
  if (state.hidden) return null
  return <IconButton icon={FileOutputIcon} label={editor.t('commonExport')} disabled={state.disabled} onClick={onClick} data-testid={testId ?? `${editor.testId}-export`} data-kit-ui-id="command:file.export" />
}
