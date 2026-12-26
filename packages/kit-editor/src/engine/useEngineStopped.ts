import { useSyncExternalStore } from 'react'
import type { KitEngine } from './kitEngine'

/** Whether the engine of `doc` stopped. */
export function useEngineStopped(doc: Pick<KitEngine, 'stopped' | 'onStop'> | null): boolean {
  return useSyncExternalStore(
    (listener) => doc?.onStop(listener) ?? (() => undefined),
    () => doc?.stopped ?? false,
  )
}
