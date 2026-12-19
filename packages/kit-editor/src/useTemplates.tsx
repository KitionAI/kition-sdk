/**
 * The shared template gallery and Save as Template (`KitTemplates 1.0` TH2 to TH8, Kit UI protocol
 * UI-V8), drawn once for every kit by the editor frame:
 *
 * - File ▸ New… opens the gallery when the host lists `template.list` and not `file.new` (TH4): a
 *   host that lists `file.new` runs its own flow, and wins when it lists both. The gallery shows the
 *   host's templates in its order, grouped by category, each by its name as plain text and its
 *   thumbnail only when that is a `data:` picture (TH3); choosing one reads, instantiates and opens
 *   it as a new, unsaved document (TH5), and tells the person what it lost and which attachments
 *   are missing (TF3, TA4). New… shows only when the kit's engine module has both static members
 *   a template needs, `forkFile` and `instantiateFormat` (TI1, E23): the engine worker, which has
 *   the module loaded for the document, says so in its info (`info.templates`), so nothing more is
 *   loaded to find out; the module is loaded in the page only once the person chooses a template.
 * - File ▸ Save as Template… packs the document with the attachments it refers to (TA9) and hands it
 *   to the host (`template.save`, TH7), which confirms it in its own dialog.
 * - TH2: `template.list` is sent from the gesture that opened the gallery and again only while it
 *   shows; `template.read` and `template.save` only from the person's choice (`templates.ts`).
 * - TH8: the editor of a new, unsaved document tells the person once that its comments and history
 *   are kept once it is saved: one the host marks `document.unsaved` (a template chosen in the
 *   gallery, opened by `files/openDocument`) and one the host handed as a template (EM35). The
 *   editor the template was chosen in does not: the notice belongs to the document it is about.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FileIcon } from '@kition/tessera/icons/react'
import { Dialog, Gallery, ICON_STROKE, toast, type GalleryItem } from '@kition/tessera/ui'
import { isTemplateThumbnail, type KitTemplateEntry } from '@kition/kit-ui-protocol'
import { useKitEditor, type KitEditor } from './editor'
import { holdNewDialog, KitTemplateError, listTemplates, newDocumentFlow, openTemplate, saveAsTemplate, type KitInstantiatedTemplate } from './templates'

/** The templates of one category, in the host's order; `category` null for those without one. */
export type TemplateGroup = { category: string | null; templates: KitTemplateEntry[] }

/** `templates` grouped by category (TH1, TH3): the groups in the order their first template comes, each in the host's order. */
export function templateGroups(templates: readonly KitTemplateEntry[]): TemplateGroup[] {
  const groups = new Map<string | null, KitTemplateEntry[]>()
  for (const template of templates) {
    const category = template.category ?? null
    const group = groups.get(category)
    if (group) group.push(template)
    else groups.set(category, [template])
  }
  return [...groups].map(([category, entries]) => ({ category, templates: entries }))
}

export type TemplatesController = {
  /** File ▸ New… opens the shared gallery (TH4): the host lists `template.list` and not `file.new`, and opens new documents. */
  gallery: boolean
  /** Opens the gallery; from the person's gesture (TH2). */
  openGallery: () => void
  /** File ▸ Save as Template… is offered: the host lists `template.save` and the engine saves. */
  saveAvailable: boolean
  /** Saves the document as a template; from the person's gesture (TH2, TH7). */
  saveAsTemplate: () => void
  /** The gallery while it shows. */
  dialog: ReactNode
}

/** What the person is told after a template was instantiated: its losses and missing attachments (TF3, TA4). */
function tellInstantiated(t: KitEditor['t'], result: KitInstantiatedTemplate) {
  if (result.lossy.length) toast.warning(t('templateLossy', { detail: result.lossy.map((entry) => entry.detail).join('; ') }))
  if (result.assets.missing.length) toast.warning(t('templateMissing', { count: result.assets.missing.length }))
}

export function useTemplates(): TemplatesController {
  const editor = useKitEditor()
  const { host, t, testId } = editor
  const services = { hasService: (service: Parameters<typeof host.hasService>[0]) => host.hasService?.(service) ?? false }
  const formats = host.formats ?? []
  const canOpen = host.kitFiles?.canOpen === true
  // TI1, E23: only an engine whose module has both static members makes a document of a template.
  const instantiates = editor.session.doc?.info.templates === true
  const gallery = newDocumentFlow(services) === 'gallery' && formats.length > 0 && canOpen && instantiates
  const saveAvailable = services.hasService('template.save') && editor.session.doc != null
  const [open, setOpen] = useState(false)
  const release = useRef<(() => void) | null>(null)
  const latest = useRef(editor)
  latest.current = editor

  const close = useCallback(() => {
    release.current?.()
    release.current = null
    setOpen(false)
  }, [])
  useEffect(() => () => release.current?.(), [])

  const openGallery = useCallback(() => {
    if (!gallery || release.current) return
    // TH2: the gallery opens only from a gesture, which its template.list requests share while it shows.
    const held = holdNewDialog()
    if (!held) return
    release.current = held
    setOpen(true)
  }, [gallery])

  const choose = useCallback(
    (id: string) => {
      const editor = latest.current
      const { host, t } = editor
      // In the click's own handler: openTemplate takes the gesture before it awaits anything (TH2).
      const opening = openTemplate(host, id, { kit: host.kit.id, formats: host.formats, engine: host.templateEngine })
      close()
      void opening.then(
        ({ opened, result }) => {
          if (opened) tellInstantiated(t, result)
        },
        (error: unknown) => editor.report(t(error instanceof KitTemplateError && error.reason === 'template-unsupported' ? 'templateOpenUnsupported' : 'templateOpenFailed'), error),
      )
    },
    [close],
  )

  const saving = useRef(false)
  const saveTemplate = useCallback(() => {
    const editor = latest.current
    const { host, t } = editor
    const doc = editor.session.doc
    if (saving.current || !doc || !(host.hasService?.('template.save') ?? false)) return
    saving.current = true
    const name = host.init.document.name || host.init.document.path.split('/').pop() || 'Untitled'
    void saveAsTemplate(host, { kit: host.kit.id, name, bytes: () => doc.save() })
      .then(
        (id) => {
          if (id !== null) toast.success(t('templateSaved'))
        },
        (error: unknown) => editor.report(t('templateSaveFailed'), error),
      )
      .finally(() => {
        saving.current = false
      })
  }, [])

  // TH8: this document is new and unsaved (the host marked it, or handed a template, EM35); say so once.
  const handed = host.template
  const unsaved = host.init?.document?.unsaved === true || handed != null
  useEffect(() => {
    if (handed) tellInstantiated(latest.current.t, handed)
    if (unsaved) toast.info(latest.current.t('templateNotSaved'))
  }, [handed, unsaved])

  const dialog = open ? <TemplateGallery testId={`${testId}-template-gallery`} t={t} onClose={close} onChoose={choose} /> : null
  return { gallery, openGallery, saveAvailable, saveAsTemplate: saveTemplate, dialog }
}

type GalleryState = { status: 'loading' } | { status: 'ready'; templates: KitTemplateEntry[] } | { status: 'failed' }

/** The gallery's dialog: the host's templates by category (TH1, TH3), each chosen with a click or Enter. */
function TemplateGallery({ testId, t, onClose, onChoose }: { testId: string; t: KitEditor['t']; onClose: () => void; onChoose: (id: string) => void }) {
  const editor = useKitEditor()
  const [state, setState] = useState<GalleryState>({ status: 'loading' })
  const latest = useRef(editor)
  latest.current = editor
  useEffect(() => {
    let stale = false
    const editor = latest.current
    listTemplates(editor.host).then(
      (templates) => {
        if (!stale) setState({ status: 'ready', templates })
      },
      (error: unknown) => {
        if (stale) return
        setState({ status: 'failed' })
        editor.report(editor.t('templateListFailed'), error)
      },
    )
    return () => {
      stale = true
    }
  }, [])
  const groups = useMemo(() => (state.status === 'ready' ? templateGroups(state.templates) : []), [state])
  const headed = groups.length > 1 || groups.some((group) => group.category !== null)

  const itemOf = (template: KitTemplateEntry, index: number): GalleryItem => ({
    key: template.id,
    label: template.name,
    // TH3: a thumbnail is shown only as a `data:` picture; anything else is never loaded.
    preview: template.thumbnail && isTemplateThumbnail(template.thumbnail) ? <img className="kui-template-thumbnail" src={template.thumbnail} alt="" draggable={false} /> : <FileIcon size={28} strokeWidth={ICON_STROKE} aria-hidden="true" />,
    body: <span className="kui-template-name">{template.name}</span>,
    testId: `${testId}-item-${index}`,
  })

  let body: ReactNode
  if (state.status === 'loading') body = <p className="kui-muted" role="status" data-testid={`${testId}-loading`}>{t('templateLoading')}</p>
  else if (state.status === 'failed') body = <p className="kui-muted" role="status" data-testid={`${testId}-failed`}>{t('templateListFailed')}</p>
  else if (!groups.length) body = <p className="kui-muted" role="status" data-testid={`${testId}-empty`}>{t('templateNone')}</p>
  else {
    let index = 0
    body = groups.map((group, at) => {
      const heading = group.category ?? t('templateUncategorized')
      const items = group.templates.map((template) => itemOf(template, index++))
      return (
        <section key={group.category ?? '\u0000'} className="kui-template-group" data-testid={`${testId}-group-${at}`}>
          {headed ? <h3 className="kui-template-category">{heading}</h3> : null}
          <Gallery label={headed ? heading : t('templateGalleryLabel')} items={items} cell="card" cellRole="button" cellSize={{ width: 148, height: 'auto' }} fill gap={12} group={`${testId}-groups`} tooltip="none" onPick={(key) => onChoose(key)} testId={`${testId}-grid-${at}`} />
        </section>
      )
    })
  }
  return (
    <Dialog title={t('templateGallery')} onClose={onClose} closeButton width={640} testId={testId}>
      <div className="kui-template-gallery">{body}</div>
    </Dialog>
  )
}
