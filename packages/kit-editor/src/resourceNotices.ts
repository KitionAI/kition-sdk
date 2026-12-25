import { useEffect, useRef } from 'react'
import { toast } from '@kition/tessera/ui'
import type { KitEngine } from './engine/kitEngine'

/** One notice at a time about the files of the kit that are not on this machine. */
const NOTICE = 'kit-resources'
/** What waits less than this is done before a person wonders (milliseconds). */
const WORTH_TELLING_MS = 400

/**
 * Tells the person about the files the kit brings (its fonts) that are not on this machine yet
 * (docs/standards/kit-resources.md): that what they asked for waits for them, that it was not done
 * without them, or that the document is shown with similar fonts for now. For every kit.
 */
export function useResourceNotices(doc: Pick<KitEngine, 'held' | 'missing' | 'onResources'> | null, t: (key: string) => string) {
  const latest = useRef(t)
  latest.current = t
  useEffect(() => {
    if (!doc) return undefined
    let refused = doc.held.refused
    let lacking = false
    let telling: ReturnType<typeof setTimeout> | null = null
    /** The wait is over; answers whether there was one. */
    const settle = () => {
      if (telling === null) return false
      clearTimeout(telling)
      telling = null
      return true
    }
    const tell = () => {
      if (doc.held.refused > refused) {
        settle()
        toast.error(latest.current('resourcesRefused'), { id: NOTICE })
      } else if (doc.held.waiting) {
        telling ??= setTimeout(() => toast.loading(latest.current('resourcesComing'), { id: NOTICE }), WORTH_TELLING_MS)
      } else {
        if (settle()) toast.dismiss(NOTICE)
        if (doc.missing.length && !lacking) toast.warning(latest.current('resourcesLacking'), { id: NOTICE })
      }
      refused = doc.held.refused
      lacking = doc.missing.length > 0
    }
    tell()
    const stop = doc.onResources(tell)
    return () => {
      stop()
      if (settle()) toast.dismiss(NOTICE)
    }
  }, [doc])
}
