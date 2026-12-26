/**
 * Saving on its own (`EditorFrame`'s `autosave`): a moment after the last change, and when the page
 * goes away. Not a read-only document, not while the host denies or disabled Save (UI-C2), and not
 * while the kit says it waits for the person (a file changed on disk). A file changed on disk is
 * refused by the save itself; the person is asked instead, so that refusal is not reported here. One
 * that was moved or deleted (`fileGone`) waits for their answer, with no save meanwhile.
 * An engine that stopped has nothing to save; the frame's bar says it.
 * While an agent's run edits the document it waits, and saves once the run ended or was taken back
 * (`useKitSession`'s `save`), or after two minutes when the run hangs. The page going away does not wait: the person's own edits would go too.
 * Document data a commit did not keep (`dataUnkept`) is not tried again by itself: the next change's
 * save, the person's, or the page going away tries it.
 * It saves quietly: the top bar's save state says Saved, with no notice each time (the Save
 * button's notice is for a save the person asked for).
 */
import { useEffect, useRef } from 'react'
import { useKitEditor } from '../editor'
import { isFileChangedError } from '../engine/useKitDocument'
import { useUi } from '../uiContext'

/** How long a document stays unsaved after a change before it saves itself. */
export const AUTOSAVE_MS = 1000

export type AutosaveOptions = {
  /** Milliseconds after the last change; `AUTOSAVE_MS` by default. */
  delayMs?: number
  /** The kit waits for the person (a change on disk to merge or keep): no save meanwhile. */
  waiting?: boolean
}

/**
 * The page's storage key that turns autosave off for a kit (`kit.<kit>.autosave` = `off`), for tests
 * that need unsaved edits; read once, when the editor loads.
 */
export const autosaveSwitch = (kit: string) => `${kit}.autosave`

function switchedOff(kit: string) {
  try {
    return window.localStorage.getItem(autosaveSwitch(kit)) === 'off'
  } catch {
    return false
  }
}

/** Saves the open document on its own; renders nothing. @internal */
export function Autosave({ delayMs = AUTOSAVE_MS, waiting = false }: AutosaveOptions) {
  const editor = useKitEditor()
  const { session, host, t } = editor
  const ui = useUi()
  // The host's choice, not the person's: a person who hid the Save button still has saves.
  const save = ui.state('action:save')
  const allowed = !host.readOnly && !save.denied && !save.hostDisabled
  const off = useRef(switchedOff(host.kit?.id ?? 'kit'))
  const { dirty, fileGone, saving, stopped } = session
  const revision = session.change?.revision
  const latest = useRef({ editor, allowed, waiting })
  latest.current = { editor, allowed, waiting }

  useEffect(() => {
    if (off.current || !dirty || saving || !allowed || waiting || stopped || fileGone) return undefined
    const timer = window.setTimeout(() => {
      const now = latest.current
      if (!now.allowed || now.waiting || now.editor.session.stopped || !now.editor.session.dirty) return
      void now.editor.session.save({ auto: true }).catch((error: unknown) => {
        if (!isFileChangedError(error)) now.editor.report(t('saveFailed'), error)
      })
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [allowed, delayMs, dirty, fileGone, revision, saving, stopped, t, waiting])

  // The page goes away (its tab closed, the app quit): save what is unsaved, as far as there is time.
  // A write under way is enough unless the document changed since its bytes were taken.
  useEffect(() => {
    const flush = () => {
      const now = latest.current
      if (!off.current && now.allowed && !now.waiting && !now.editor.session.stopped && (now.editor.session.dirty || now.editor.session.held || now.editor.session.dataUnkept) && (!now.editor.session.saving || now.editor.session.overtaken())) void now.editor.session.save().catch(() => undefined)
    }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])

  return null
}
