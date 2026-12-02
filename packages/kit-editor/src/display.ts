import type { KitDocumentPermissions } from '@kition/kit-ui-protocol'

/** Shared command paths that take document content out of the editor. */
export function withheldCommand(id: string, permissions?: KitDocumentPermissions) {
  if (!permissions) return false
  if (/^file\.(?:export|print)/.test(id)) return !permissions.export
  if (id === 'file.download') return !permissions.download
  // The working-format copy goes through the export writer.
  if (id === 'file.saveCopy' || id === 'file.saveACopy') return !permissions.download || !permissions.export
  return permissions.copy === false && /^edit\.(?:copy|cut)(?:$|[A-Z])/.test(id)
}

/** Own input fields keep their native clipboard. A kit's formula bar and text sink contain document content. */
function shellField(target: EventTarget | null) {
  return target instanceof Element && target.matches('input, textarea') &&
    !!target.closest('.kui-find-host, .kui-zoom, [data-shell-field]')
}

/** Install before mounting the kit, including its portals and document-level event handlers. */
export function guardFrameOutput(permissions: KitDocumentPermissions) {
  const listeners = new AbortController()
  const capture = { capture: true, signal: listeners.signal }
  const stop = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const restore: (() => void)[] = []
  if (permissions.copy === false) {
    for (const name of ['copy', 'cut', 'dragstart']) {
      window.addEventListener(name, (event) => {
        if (!shellField(event.target)) stop(event)
      }, capture)
    }
    const clipboard = navigator.clipboard
    for (const name of ['writeText', 'write'] as const) {
      if (typeof clipboard?.[name] !== 'function') continue
      const own = Object.getOwnPropertyDescriptor(clipboard, name)
      Object.defineProperty(clipboard, name, { configurable: true, value: async () => {
        throw new DOMException('Copy is disabled for this document', 'NotAllowedError')
      } })
      restore.push(() => {
        if (own) Object.defineProperty(clipboard, name, own)
        else Reflect.deleteProperty(clipboard, name)
      })
    }
  }
  if (!permissions.export || permissions.copy === false) {
    window.addEventListener('keydown', (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (!permissions.export && ((!event.shiftKey && key === 'p') || (event.shiftKey && key === 'e'))) stop(event)
      if (permissions.copy === false && !event.shiftKey && (key === 'c' || key === 'x') && !shellField(event.target)) stop(event)
    }, capture)
  }
  return () => {
    listeners.abort()
    for (const reset of restore) reset()
  }
}
