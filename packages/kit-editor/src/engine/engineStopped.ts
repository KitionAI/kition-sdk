/**
 * An engine that trapped. A kit's engine is one WebAssembly instance: when it traps (a panic, a memory
 * or stack overflow), the call ends in the middle of its work, and what the instance holds may be half
 * changed. So nothing more is asked of it, a save included: the worker answers no request, the page's
 * `KitEngine` fails (`KitEngineStopped`), and the person opens the document again from its file.
 */
import { useSyncExternalStore } from 'react'
import type { KitEngine } from './kitEngine'

/** What every call answers once the document's engine stopped. */
export class KitEngineStopped extends Error {
  constructor(why: string) {
    super(`the document's engine stopped (${why}); open the document again`)
    this.name = 'KitEngineStopped'
  }
}

/** Whether `error` ended an engine's call in the middle: a WebAssembly trap, or its stack ran out. */
export function isTrap(error: unknown): boolean {
  return error instanceof WebAssembly.RuntimeError || (error instanceof Error && /call stack|too much recursion/i.test(error.message))
}

/**
 * `target`, an engine's document, whose calls tell `trapped` when one traps, also where the caller
 * takes the error for a plain refusal.
 */
export function watched<T extends object>(target: T, trapped: (error: unknown) => void): T {
  const calls = new Map<PropertyKey, { method: unknown; call: (...args: unknown[]) => unknown }>()
  const watch = <R>(work: () => R): R => {
    try {
      return work()
    } catch (error) {
      if (isTrap(error)) trapped(error)
      throw error
    }
  }
  return new Proxy(target, {
    // An engine's getters and methods take the object itself, not the proxy.
    get: (_, key) => {
      const method: unknown = watch(() => Reflect.get(target, key, target))
      if (typeof method !== 'function' || key === 'constructor') return method
      const known = calls.get(key)
      if (known?.method === method) return known.call
      const call = (...args: unknown[]) => {
        const answer = watch(() => Reflect.apply(method, target, args) as unknown)
        if (answer instanceof Promise) answer.catch((error: unknown) => isTrap(error) && trapped(error))
        return answer
      }
      calls.set(key, { method, call })
      return call
    },
    set: (_, key, value) => Reflect.set(target, key, value, target),
  })
}

/** Whether the engine of `doc` stopped. */
export function useEngineStopped(doc: Pick<KitEngine, 'stopped' | 'onStop'> | null): boolean {
  return useSyncExternalStore(
    (listener) => doc?.onStop(listener) ?? (() => undefined),
    () => doc?.stopped ?? false,
  )
}
