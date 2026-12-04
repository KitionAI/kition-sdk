/**
 * The document's outgoing links reported to the host (capability `links`, Kit UI protocol section
 * 7i; KitLinks 1.0 LK4): after it opens and after a change that altered them, at most about once
 * a second, and only when they changed. The host keeps the latest as the document's live link set
 * (LR1); Kition packs the files a document links with a copy sent to someone else.
 */
import { parseLinksChanged, type KitLink } from '@kition/kit-ui-protocol'
import type { HostConnection } from './host'

type Host = Pick<HostConnection, 'peer' | 'init'>

/** At most one report per this many milliseconds (LK4). */
export const LINKS_REPORT_MS = 1000

export type LinkReporter = {
  /** Whether the host takes links (it lists `links`). */
  available: boolean
  /** Reports `links` (checked, UI-N1): now, or after the pause, and only when they changed. */
  report(links: readonly KitLink[]): void
  /** Stops a waiting report. */
  close(): void
}

/** A reporter of the document's links to `host`; a no-op where the host does not list `links`. */
export function createLinkReporter(host: Host, now: () => number = Date.now): LinkReporter {
  const available = host.init.capabilities.includes('links')
  let sent: string | null = null
  let lastAt = Number.NEGATIVE_INFINITY
  let waiting: KitLink[] | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const send = (links: KitLink[]) => {
    const text = JSON.stringify(links)
    if (text === sent) return
    sent = text
    lastAt = now()
    host.peer.notify('links/changed', { links })
  }
  return {
    available,
    report(links) {
      if (!available) return
      const checked = parseLinksChanged({ links }) ?? []
      const wait = lastAt + LINKS_REPORT_MS - now()
      if (wait <= 0 && !timer) return send(checked)
      waiting = checked
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        const next = waiting
        waiting = null
        if (next) send(next)
      }, Math.max(0, wait))
    },
    close() {
      if (timer) clearTimeout(timer)
      timer = null
      waiting = null
    },
  }
}
