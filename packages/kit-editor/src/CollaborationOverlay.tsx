import { useEffect, useReducer, useRef, useState, type CSSProperties } from 'react'
import { colourOf, type KitHistoryAuthor, type KitLease, type KitPeerPresence, type KitPresenceCaret, type KitPresenceRange } from '@kition/kit-ui-protocol'
import { textOn } from './brand'
import { useKitEditor } from './editor'
import { useHistoryAuthors } from './historyAuthors'
import { useLeases } from './lease'
import { usePresence, type PresenceRect } from './presence'

/** Object id (also a kit's lease scope), text position, or both ends of a text selection.
 * Return each visible fragment in local canvas CSS pixels. */
export type CollaborationLocate = (target: string | KitPresenceCaret | KitPresenceRange) => PresenceRect | readonly PresenceRect[] | null

type Props = { authors?: readonly KitHistoryAuthor[]; peers: readonly KitPeerPresence[]; leases: readonly KitLease[]; locate: CollaborationLocate }
type Mark = { kind: 'caret' | 'lease' | 'selection' | 'range' | 'history'; offset?: number; key: string; rect: PresenceRect; color: string; label?: string }
export const CARET_FLAG_MS = 2000
export const SELECTION_TINT_OPACITY = 0.32

function place({ peers, leases, authors, locate }: Props) {
  const marks: Mark[] = []
  const found = new Map<string, readonly PresenceRect[]>()
  function add(target: Parameters<CollaborationLocate>[0], kind: Mark['kind'], principal: string, color: string, label?: string, offset?: number) {
    const id = JSON.stringify(target)
    let rects = found.get(id)
    if (!rects) {
      const result = locate(target)
      rects = !result ? [] : 'x' in result ? [result] : result
      found.set(id, rects)
    }
    rects.forEach((rect, i) => marks.push({ kind, key: JSON.stringify([principal, kind, id, i]), rect, color, label, offset }))
  }
  for (const peer of peers) {
    const color = colourOf(peer.principal, peer.color)
    for (const id of new Set(peer.selection)) add(id, 'selection', peer.principal, color)
    if (peer.textRange) {
      const { anchor, focus } = peer.textRange
      if (anchor.object !== focus.object || anchor.field !== focus.field || anchor.offset !== focus.offset) add(peer.textRange, 'range', peer.principal, color)
    }
    const caret = peer.caret ?? peer.textRange?.focus
    if (caret) add(caret, 'caret', peer.principal, color, peer.name)
  }
  for (const { scope, holder } of leases) {
    if (!holder.self) add(scope, 'lease', holder.principalId, colourOf(holder.principalId, holder.color), `${holder.name} is editing`)
  }
  const outlined = new Map<string, Set<string>>()
  for (const { author, objects } of authors ?? []) {
    const color = colourOf(author.principal, author.color)
    for (const id of objects) {
      let people = outlined.get(id)
      if (!people) outlined.set(id, people = new Set())
      if (people.has(author.principal)) continue
      add(id, 'history', author.principal, color, author.name, 2 * people.size)
      people.add(author.principal)
    }
  }
  return marks
}

function Flag({ mark, visible }: { mark: Mark; visible: boolean }) {
  const [recent, setRecent] = useState(mark.kind === 'caret')
  useEffect(() => {
    if (mark.kind !== 'caret') return
    const timer = setTimeout(() => setRecent(false), CARET_FLAG_MS)
    return () => clearTimeout(timer)
  }, [mark.kind])
  if (!recent && !visible) return null
  return <span className="kui-collaborator-flag" style={{ color: textOn(mark.color), backgroundColor: mark.color, ...(mark.rect.y < 20 && { top: '100%', bottom: 'auto' }) }}>{mark.label}</span>
}

function Marks({ marks, layer }: { marks: Mark[]; layer: React.RefObject<HTMLDivElement | null> }) {
  const [hovered, hover] = useState<string | null>(null)
  useEffect(() => {
    const element = layer.current!
    const canvas = element.parentElement!
    // Listen on the drawing surface so an editor still receives every pointer event underneath.
    const move = (event: PointerEvent) => {
      let hit: string | null = null
      for (const node of element.querySelectorAll<HTMLElement>('[data-flag]')) {
        const rect = node.getBoundingClientRect()
        if (event.clientX < rect.left - 2 || event.clientX > rect.right + 2 || event.clientY < rect.top || event.clientY > rect.bottom) continue
        hit = node.dataset.flag!
        if (node.dataset.mark === 'caret') break
      }
      hover(hit)
    }
    const leave = () => hover(null)
    canvas.addEventListener('pointermove', move, true)
    canvas.addEventListener('pointerleave', leave)
    return () => {
      canvas.removeEventListener('pointermove', move, true)
      canvas.removeEventListener('pointerleave', leave)
    }
  }, [layer])
  return marks.map((mark) => {
    const { rect, kind, color } = mark
    const style: CSSProperties = { position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxSizing: 'border-box' }
    if (kind === 'caret') Object.assign(style, { backgroundColor: color, width: Math.max(2, rect.width), zIndex: 2 })
    else if (kind === 'range') Object.assign(style, { backgroundColor: color, opacity: SELECTION_TINT_OPACITY })
    else if (kind === 'history') Object.assign(style, { outline: `2px solid ${color}`, outlineOffset: mark.offset })
    else style.border = `2px ${kind === 'lease' ? 'dashed' : 'solid'} ${color}`
    return <span key={mark.key} data-mark={kind} data-flag={mark.label ? mark.key : undefined} style={style}>
      {mark.label && <Flag mark={mark} visible={hovered === mark.key} />}
    </span>
  })
}

function ActiveOverlay(props: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const [, redraw] = useReducer(value => value + 1, 0)
  useEffect(() => {
    const surface = layer.current!.parentElement!
    let frame: number | null = null
    const refresh = () => {
      frame ??= requestAnimationFrame(() => { frame = null; redraw() })
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh)
    resize?.observe(surface)
    window.addEventListener('scroll', refresh, true)
    window.addEventListener('resize', refresh)
    surface.addEventListener('wheel', refresh, { passive: true, capture: true })
    return () => {
      resize?.disconnect()
      window.removeEventListener('scroll', refresh, true)
      window.removeEventListener('resize', refresh)
      surface.removeEventListener('wheel', refresh, true)
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [])
  return <div ref={layer} aria-hidden="true" className="kui-collaboration-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    <Marks marks={place(props)} layer={layer} />
  </div>
}

/** For callers that already subscribe to peers and leases. */
export function CollaborationMarks(props: Props) {
  if (!props.peers.some(p => p.caret || p.textRange || p.selection.length) && !props.leases.some(l => !l.holder.self) && !props.authors?.some(a => a.objects.length)) return null
  return <ActiveOverlay {...props} />
}

/** Mount beside the canvas inside KitEditorProvider, sharing its positioning and transform. */
export function CollaborationOverlay({ locate }: { locate: CollaborationLocate }) {
  const { host } = useKitEditor()
  const { peers } = usePresence(host)
  const { leases } = useLeases()
  const authors = useHistoryAuthors(host.historyAuthors)
  return <CollaborationMarks authors={authors} peers={peers} leases={leases} locate={locate} />
}
