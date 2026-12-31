/**
 * The person's review of the agent's headless draft of a file (KHP A13, A14; Kition's
 * `HeadlessDraftReview.tsx`): the structured comparison `GET /api/v1/kits/drafts/compare` answers
 * (objects created, changed field by field before and after, moved, deleted; texts; what was left
 * out when the draft changes more than the review lists; or why a kit without an object model
 * cannot be compared), the file now and with the draft as pictures, and Merge and Discard, which
 * only the person can press. A merge the gateway refuses as `stale` (the file, or its comments,
 * changed since the draft forked) reads the comparison again, says which changed, and offers "Merge
 * and overwrite" instead, over the versions that comparison was made against (`versions`, which
 * the overwrite names: the gateway refuses it again when either moved since); nothing is
 * overwritten without a comparison that read. A merge whose comments the gateway could not keep beside the file merges the file and keeps
 * the draft (`draftKept`, with its `warnings`): the review says so and stays open and usable, to
 * merge again or discard (document-data D18), and its host takes the merged file (`onKept`). A
 * draft whose comparison cannot be read can still be discarded. A draft without a version (`null`: its content did
 * not read as it was compared) is not merged: the gateway could not tell it from a later one.
 */
import type { Gateway } from './gateway'
import { GatewayError } from './gateway'
import { t } from './i18n'
import { h, toast } from './ui'

/** The headless draft of a file, as `GET /api/v1/kits/drafts` lists it. */
export type DraftListing = { path: string; kit?: string; state: 'open' | 'ready'; stale: boolean; updated?: number }

type Value = unknown
type Edit = { field?: string; named?: string; before?: Value; after?: Value }
type Entry = { id?: string; type?: string; fields?: string[]; edits?: Edit[]; from?: Value; to?: Value; values?: Record<string, Value> }
type Text = { id?: string; field?: string; before?: Value; after?: Value }
export type Comparison = {
  path: string
  kit: string
  state: string
  /** The file or its document data changed since the draft forked. */
  stale: boolean
  /** Which of them changed: `file`, `data` (its comments). */
  changed?: Array<'file' | 'data'>
  /** The versions this comparison was made against (`{ file, data }`): an overwrite names them. */
  versions?: { file: string | null; data: string | null }
  /** The draft's own version: a merge and a discard name it, and are refused when the draft, as they check it, has another one. */
  version?: string | null
  diff: { created?: Entry[]; changed?: Entry[]; moved?: Entry[]; deleted?: Entry[]; texts?: Text[]; truncated?: Record<string, number> } | null
  diffUnavailable?: string
  summary: { base?: string; draft?: string }
  previews?: { base?: string; draft?: string }
}

/**
 * What `POST /api/v1/kits/drafts/merge` answers: `versions`, the versions the merge left (`{ file, data }`,
 * as a comparison names them; absent from an older gateway).
 */
export type MergeAnswer = { path: string; merged: boolean; sha256: string; versions?: { file: string | null; data: string | null }; warnings?: string[]; draftKept?: boolean }

/** How many entries of each list the review shows before "and N more". */
const LISTED = 50

/** A value of a change as the review shows it: text as it is, `{excerpt, length}` as its excerpt, the rest as JSON. */
export function shown(value: Value): string {
  if (value === undefined || value === null) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && 'excerpt' in value) return String((value as { excerpt: unknown }).excerpt)
  return JSON.stringify(value)
}

function side(label: string, png: string | undefined, summary: string | undefined, testId: string) {
  const figure = h('figure', { class: 'side', 'data-testid': testId }, h('figcaption', {}, label))
  figure.append(png ? h('img', { src: `data:image/png;base64,${png}`, alt: label }) : h('div', { class: 'side__empty' }, t('noPreview')))
  if (summary) figure.append(h('p', { class: 'side__summary' }, summary))
  return figure
}

function entryRow(kind: 'created' | 'changed' | 'moved' | 'deleted', entry: Entry) {
  const label = { created: t('changeCreated'), changed: t('changeChanged'), moved: t('changeMoved'), deleted: t('changeDeleted') }[kind]
  const item = h('li', { class: 'change', 'data-change': kind, 'data-testid': `change-${kind}` }, h('span', { class: 'change__kind' }, label), h('span', { class: 'change__type' }, `${entry.type ?? ''} ${entry.id ?? ''}`.trim()))
  if (kind === 'changed' && entry.edits?.length) {
    const edits = h('ul', { class: 'edits' })
    for (const edit of entry.edits.slice(0, LISTED)) {
      edits.append(h('li', { 'data-testid': 'edit' }, h('code', { class: 'edit__field' }, edit.named ?? edit.field ?? ''), ' ', h('del', {}, shown(edit.before)), ' → ', h('ins', {}, shown(edit.after))))
    }
    item.append(edits)
  } else if (kind === 'changed' && entry.fields?.length) {
    item.append(h('span', { class: 'change__fields' }, entry.fields.join(', ')))
  } else if (kind === 'moved') {
    item.append(h('span', { class: 'change__fields' }, `${shown(entry.from)} → ${shown(entry.to)}`))
  } else if (kind === 'created' && entry.values) {
    item.append(h('span', { class: 'change__fields' }, Object.keys(entry.values).join(', ')))
  }
  return item
}

/** The comparison as the review shows it. */
export function renderComparison(comparison: Comparison) {
  const root = h('div', { class: 'comparison', 'data-testid': 'draft-comparison' })
  root.append(h('div', { class: 'sides' }, side(t('before'), comparison.previews?.base, comparison.summary?.base, 'draft-before'), side(t('after'), comparison.previews?.draft, comparison.summary?.draft, 'draft-after')))
  const diff = comparison.diff
  if (!diff) {
    root.append(h('p', { class: 'review__note', 'data-testid': 'draft-no-model' }, t('noModel', { reason: comparison.diffUnavailable ?? '' })))
    return root
  }
  const lists = ['created', 'changed', 'moved', 'deleted'] as const
  root.append(h('ul', { class: 'counts', 'data-testid': 'draft-counts' }, ...lists.map((kind) => h('li', {}, t(kind, { count: diff[kind]?.length ?? 0 })))))
  const rows = lists.flatMap((kind) => (diff[kind] ?? []).map((entry) => entryRow(kind, entry)))
  root.append(rows.length ? h('ul', { class: 'changes' }, ...rows.slice(0, LISTED * 4)) : h('p', { class: 'review__note' }, t('noChanges')))
  if (diff.texts?.length) {
    const texts = h('section', { class: 'texts', 'data-testid': 'draft-texts' }, h('h3', {}, t('texts')))
    for (const text of diff.texts.slice(0, LISTED)) texts.append(h('div', { class: 'text' }, h('del', {}, shown(text.before)), h('ins', {}, shown(text.after))))
    root.append(texts)
  }
  const truncated = Object.entries(diff.truncated ?? {}).filter(([, count]) => count > 0)
  if (truncated.length) root.append(h('p', { class: 'review__note', 'data-testid': 'draft-truncated' }, t('truncated', { what: truncated.map(([what, count]) => `${count} ${what}`).join(', ') })))
  return root
}

/**
 * The review of the draft of `path` in `container`; `onDone` hears a merge or a discard that ends
 * the review (its host closes it), `onKept` a merge that wrote the file and kept the draft (the
 * review stays open; its host takes the merged file). `beforeMerge` may refuse a merge (the editor
 * has unsaved edits): it answers why.
 */
export function mountReview(gateway: Gateway, path: string, container: HTMLElement, hooks: { onDone: (outcome: 'merged' | 'discarded') => void; onKept?: () => void; beforeMerge?: () => string | null }) {
  let current = true
  const body = h('div', { class: 'review__body', 'aria-live': 'polite' })
  const stale = h('p', { class: 'review__stale', role: 'alert', 'data-testid': 'draft-stale', hidden: true }, t('stale'))
  const kept = h('div', { class: 'review__stale', role: 'alert', 'data-testid': 'draft-kept', hidden: true })
  /** Beside `kept`, which may say that the draft holds the only copy of its comments. */
  const unread = h('p', { class: 'review__stale', role: 'alert', 'data-testid': 'draft-unread', hidden: true }, t('draftUnread'))
  const merge = h('button', { type: 'button', class: 'button button--primary', 'data-testid': 'draft-merge', disabled: true }, t('merge'))
  const overwrite = h('button', { type: 'button', class: 'button button--danger', 'data-testid': 'draft-overwrite', hidden: true }, t('overwrite'))
  const discard = h('button', { type: 'button', class: 'button', 'data-testid': 'draft-discard', disabled: true }, t('discard'))
  const actions = h('div', { class: 'review__actions' }, discard, merge, overwrite)
  container.replaceChildren(h('div', { class: 'review', 'data-testid': 'draft-review' }, h('p', { class: 'review__hint' }, t('reviewHint')), stale, kept, unread, body, actions))
  /** What the last comparison that read was made against: a merge or an overwrite goes over it, and only after one. */
  let reviewed: Pick<Comparison, 'versions' | 'version'> | null = null
  /**
   * The draft's version as it is listed, where the comparison names none: Discard is of that one. It was listed
   * before the comparison on the screen, so a draft that was stored since is not discarded by this name.
   */
  let listed: string | null = null
  const listedVersion = async () => {
    const answer = await gateway.json<{ drafts?: Array<{ path: string; version?: string | null }> } | null>('api/v1/kits/drafts').catch(() => null)
    return answer?.drafts?.find((draft) => draft.path === path)?.version ?? null
  }
  /** The draft is there to discard (its comparison read, or failed for another reason than its absence). */
  let discardable = false
  /**
   * Disables the buttons while a request runs; afterwards each is enabled only as the review's state
   * allows: merging needs a comparison that read, of a draft and an original that read (`version` and
   * `versions.file` not `null`); discarding needs a draft that is there.
   */
  const busy = (on: boolean) => {
    const mergeable = reviewed !== null && reviewed.versions?.file !== null && reviewed.version !== null
    merge.disabled = on || !mergeable
    overwrite.disabled = on || !mergeable
    discard.disabled = on || !discardable
  }
  /**
   * What a merge that kept the draft (`draftKept`) left: the versions it answers, or (an older gateway
   * that answers none) the file it wrote (`sha256`). A comparison whose `versions` equal the merge's
   * in both members holds only that merge's own changes, which the review does not call changes made
   * elsewhere; each member that differs is shown as a change. Without the merge's versions only a
   * `file` change whose `versions.file` is the merged file is set aside. Merging again is a plain
   * merge: the gateway refuses it as `stale`, and the overwrite it then offers is the person's choice
   * after seeing what changed.
   */
  let keptMerge: { file: string; versions?: MergeAnswer['versions'] } | null = null
  const notice = (testId: string, title: string, lines: string[] = []) => {
    kept.replaceChildren(h('p', {}, title), ...lines.map((line) => h('p', {}, line)))
    kept.setAttribute('data-testid', testId)
    kept.hidden = false
  }
  // `staleComments`: the file is unchanged, so what changed since the fork is its comments.
  const showStale = (what: 'stale' | 'staleComments' | 'staleBoth') => {
    stale.textContent = t(what)
    stale.hidden = false
    merge.hidden = true
    overwrite.hidden = false
  }
  const plain = () => {
    stale.hidden = true
    merge.hidden = false
    overwrite.hidden = true
  }
  /**
   * Loads the comparison; `refused`: a merge was just refused as stale (`changed`, what the refusal
   * said changed), and the comparison says why; `before`: the comparison before named no version, and the
   * list named this one.
   */
  const load = async (refused: { changed?: string[] } | null = null, before: string | null = null) => {
    reviewed = null
    listed = null
    unread.hidden = true
    busy(true)
    body.replaceChildren(h('p', { class: 'review__loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), t('comparing')))
    try {
      const comparison = await gateway.json<Comparison>(`api/v1/kits/drafts/compare?${new URLSearchParams({ path, previews: 'true' })}`)
      if (current && comparison.version === null) {
        // The draft that is listed may be another than the one compared: that one is shown.
        const now = before === null ? await listedVersion() : null
        if (current && now !== null) return void load(refused, now)
        listed = before
      }
      if (!current) return
      body.replaceChildren(renderComparison(comparison))
      reviewed = { versions: comparison.versions, version: comparison.version }
      unread.hidden = comparison.version !== null
      discardable = true
      busy(false)
      // Which changed: the comparison's, else the refusal's, else a stale file, or (refused while
      // the file is not stale) its comments.
      const changed: string[] | undefined = comparison.changed?.length ? comparison.changed : (refused?.changed ?? comparison.changed)
      // The draft was edited while it was reviewed: this comparison is of the draft now, to review anew.
      if (refused?.changed?.includes('draft') && !comparison.changed?.length && !comparison.stale) {
        plain()
        notice('draft-changed', t('draftChanged'), [])
        return
      }
      const since = refused ? null : keptMerge
      let file: boolean
      let data: boolean
      if (since?.versions && comparison.versions) {
        // Since the kept merge, what changed is what is no longer the version the merge left.
        file = comparison.versions.file !== since.versions.file
        data = comparison.versions.data !== since.versions.data
      } else {
        // The file the kept merge wrote, and only that file, is not a change made elsewhere.
        const merged = since !== null && comparison.versions?.file === since.file
        file = (changed ? changed.includes('file') : comparison.stale) && !merged
        data = changed ? changed.includes('data') : Boolean(refused) && !file
      }
      if (file && data) showStale('staleBoth')
      else if (file) showStale('stale')
      else if (data || refused) showStale('staleComments')
      else plain()
    } catch (error) {
      if (!current) return
      // Nothing was reviewed: no merge and no overwrite. A draft that is there (its comparison
      // does not read) can still be discarded.
      const missing = error instanceof GatewayError && error.status === 404
      if (!missing) listed = before ?? (await listedVersion())
      if (!current) return
      discardable = !missing
      busy(false)
      body.replaceChildren(h('p', { class: 'review__failure', role: 'alert', 'data-testid': missing ? 'draft-none' : 'draft-compare-failed' }, missing ? t('noDraft', { name: path.split('/').pop() ?? path }) : `${t('compareFailed')}: ${(error as Error).message}`))
    }
  }
  const doMerge = async (overwriting: boolean) => {
    const refused = hooks.beforeMerge?.()
    if (refused) {
      toast(t('mergeFailed'), 'error', refused)
      return
    }
    // A merge goes only over a comparison that read, and an overwrite over what it reviewed.
    if (!reviewed || reviewed.versions?.file === null || reviewed.version === null) return
    const over = overwriting && reviewed?.versions !== undefined ? { versions: reviewed.versions } : {}
    busy(true)
    try {
      const answer = await gateway.send<MergeAnswer | null>('api/v1/kits/drafts/merge', { path, overwrite: overwriting, version: reviewed.version, ...over })
      const warnings = answer?.warnings ?? []
      if (answer?.draftKept) {
        // The file was merged; the draft stays listed, as it may hold the only copy of its comments:
        // the review stays open on it, compared again, to merge again or discard. Its warnings say
        // why; no overwrite is offered as if it would change that.
        toast(t('mergedDraftKept'), 'warning', warnings.join('\n'))
        notice('draft-kept', t('mergedDraftKept'), warnings)
        keptMerge = { file: answer.sha256, versions: answer.versions }
        plain()
        hooks.onKept?.()
        void load()
        return
      }
      toast(t('merged'), 'success', warnings.length ? warnings.join('\n') : undefined)
      hooks.onDone('merged')
    } catch (error) {
      if (error instanceof GatewayError && error.reason === 'stale') {
        // The file or its comments changed (again): the comparison read again says which, and an
        // overwrite then names its versions.
        const changed = (error.data as { changed?: unknown } | null | undefined)?.changed
        void load({ changed: Array.isArray(changed) ? changed.filter((item): item is string => typeof item === 'string') : undefined })
        return
      }
      if (error instanceof GatewayError && error.reason === 'unsaved') {
        // The document is open here with work not saved or kept yet: nothing was merged. Saving it
        // first is the way on; an overwrite would not change that.
        notice('draft-unsaved', t('mergeUnsaved'), [error.message])
        busy(false)
        return
      }
      toast(t('mergeFailed'), 'error', (error as Error).message)
      busy(false)
    }
  }
  merge.addEventListener('click', () => void doMerge(false))
  overwrite.addEventListener('click', () => void doMerge(true))
  discard.addEventListener('click', async () => {
    busy(true)
    try {
      const answer = await gateway.send<{ discarded?: boolean; warnings?: string[] } | null>('api/v1/kits/drafts/discard', { path, version: reviewed?.version ?? listed ?? undefined })
      if (answer?.discarded === false) {
        // The draft could not be removed: it is still there, and still listed.
        const warnings = answer.warnings ?? []
        toast(t('discardKept'), 'warning', warnings.join('\n'))
        notice('draft-discard-kept', t('discardKept'), warnings)
        busy(false)
        return
      }
      toast(t('discarded'), 'info')
      hooks.onDone('discarded')
    } catch (error) {
      if (error instanceof GatewayError && error.reason === 'stale') return void load({ changed: ['draft'] })
      toast(t('discardFailed'), 'error', (error as Error).message)
      busy(false)
    }
  })
  void load()
  return {
    reload: () => void load(),
    close: () => {
      current = false
    },
  }
}
