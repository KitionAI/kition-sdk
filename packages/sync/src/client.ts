/**
 * `SyncClient`: the client side of `kition-sync/1` (Kition platform docs/platform/reference/sync-protocol.md) over a
 * `SyncTransport`. Reconnects with backoff, re-joins every joined room with the highest server
 * `seq` it last saw for it, and queues pushes made while offline, sending them in order once
 * rejoined.
 */
import { sha256Hex } from '@kition/kit-ui-protocol'
import { capabilitySetsOf, servesCapabilitySet } from './capabilities'
import { backoffDelay } from './backoff'
import { Decoder, Outgoing, readBin, readBins } from './framing'
import { SyncLeases } from './leases'
import {
  SYNC_PROTOCOL,
  SyncRpcError,
  type AccountSettings,
  type AgentRunResult,
  type BlobGetResult,
  type BlobHasResult,
  type ChangesPushResult,
  type ClientInfo,
  type ExportGetResult,
  type HelloResult,
  type HistoryGetResult,
  type HistoryListResult,
  type HistoryRestoreResult,
  type Presence,
  type PreviewGetResult,
  type PrivateRoomCreateResult,
  type Role,
  type RoomCreateResult,
  type RoomListing,
  type RoomsListResult,
  type RoomJoinResult,
  type RoomLinkResult,
  type RoomMembersResult,
  type RoomOpenResult,
  type OpenScope,
  type RoomResolveResult,
  type SaveAuthor,
  type SaveBeginResult,
  type SnapshotGetResult,
  type SnapshotPreference,
} from './protocol'
import type { ConnectionState, SyncTransport, TransportFactory } from './transport'
import type { SaveFailure, SaveState, SaveTrigger } from './saveMachine'

export type { ConnectionState } from './transport'

/**
 * How a client with no KDM state of a document starts (protocol 1.8): `shallow: true` asks for a
 * shallow snapshot of the room's latest state (standard 2.0 rule M16a), `prefer: 'shallow'` lets
 * the server choose one for a large document. A server before 1.8 answers a full snapshot.
 */
export type SnapshotStart = { shallow?: boolean; prefer?: SnapshotPreference }

export type SyncClientOptions = {
  createTransport: TransportFactory
  client?: ClientInfo
  capabilities?: string[]
  /**
   * The start `snapshot` and a `join` with `since: null` ask for unless they are given their own
   * (protocol 1.8; omitted: full snapshots). History reads go to the server either way
   * (`history`, `historyAt`), so a shallow KDM state never needs its own.
   */
  start?: SnapshotStart
  random?: () => number
  setTimeout?: (run: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

type PendingRequest = {
  resolve: (result: unknown, bins: Uint8Array[]) => void
  reject: (error: SyncRpcError) => void
  /** Set when this request is a queued push: on disconnect it goes back to the queue instead of failing. */
  push?: QueuedPush
  /** Settles the in-flight `sendPush` wait (not the push's own promise) when it is requeued. */
  onRequeue?: () => void
}
type QueuedPush = { docId: string; changes: Uint8Array; resolve: (result: ChangesPushResult) => void; reject: (error: Error) => void }
type ChangeNotice = { changes: Uint8Array; seq?: number; from?: string }
/** A `join` under way: the live changes it holds back (`live`), and the time they wait (`wait`; `timer` while any does). */
type CatchUp = { live: ChangeNotice[]; wait: () => void; timer?: unknown }

/** A token, or what answers one: asked again on every connection attempt, so it can refresh. */
export type SyncToken = string | (() => string | Promise<string>)

/** How long a live change waits for the catch-up it follows, from it and from each page answered since. */
export const LIVE_HOLD_MS = 10_000

/** How long a message waits for the next of the binary frames it declared. A browser says nothing of a large frame that is still arriving, so this is long. */
export const FRAME_WAIT_MS = 120_000

/** A message without a number as its `seq` says nothing of what came before it. */
const isSeq = (seq: unknown): seq is number => Number.isFinite(seq)

const disconnected = () => new SyncRpcError(-32000, 'disconnected', { code: 'unavailable' })

export class SyncClient {
  private readonly options: SyncClientOptions
  private url = ''
  private token: SyncToken = ''
  private transport: SyncTransport | undefined
  private decoder = new Decoder()
  /** Runs while a message waits for its next binary frame. */
  private frameTimer: unknown
  private nextId = 1
  private pending = new Map<string, PendingRequest>()
  private pushQueue: QueuedPush[] = []
  private joined = new Set<string>()
  /** The server `seq` up to which every change of a doc was received and handed on without a gap,
   * for re-joining after a reconnect without a KDM version of its own. */
  private lastSeq = new Map<string, number>()
  /** Changes received past a gap after `lastSeq`, as the first and last `seq` of each row of them: they count once what is missing arrives. */
  private aheadSeqs = new Map<string, Array<[first: number, last: number]>>()
  /** The catch-ups under way that hold live changes back, per doc: those follow what the server answers. */
  private catchUps = new Map<string, Set<CatchUp>>()
  // Field initializers run before the constructor sets `options`: read them when used.
  private readonly timers = {
    setTimeout: (run: () => void, ms: number): unknown => (this.options.setTimeout ?? ((next: () => void, wait: number) => setTimeout(next, wait)))(run, ms),
    clearTimeout: (handle: unknown): void => (this.options.clearTimeout ?? ((value: unknown) => clearTimeout(value as number)))(handle),
  }
  private changesListeners = new Map<string, Set<(notice: ChangeNotice) => void>>()
  private presenceListeners = new Map<string, Set<(peers: Presence[]) => void>>()
  private accessListeners = new Map<string, Set<(role: Role | null) => void>>()
  /** This person's role in each joined room, as its last join or `room/access` said. */
  private roles = new Map<string, Role>()
  private stateListeners = new Set<(state: ConnectionState) => void>()
  private roomsListeners = new Set<(docId: string, room: RoomListing | null) => void>()
  private accountListeners = new Set<(settings: AccountSettings) => void>()
  private resolvedListeners = new Set<(docId: string) => void>()
  private saveListeners = new Map<string, Set<(save: SaveState) => void>>()
  private reconnectAttempt = 0
  private reconnectTimer: unknown
  private closed = false
  private readyForPushes = false
  private connectionState: ConnectionState = 'offline'
  private hello: HelloResult | undefined

  constructor(options: SyncClientOptions) {
    this.options = options
  }

  get state(): ConnectionState {
    return this.connectionState
  }

  /** The handshake result from the most recent successful `sync/hello`. */
  get principal() {
    return this.hello?.principal
  }

  /**
   * The scope of an open-token connection (protocol 1.10, RM1), from the most recent handshake:
   * its one file generation and role; `undefined` for any other connection or before the first.
   */
  get open(): OpenScope | undefined {
    const open = this.hello?.open
    return open && typeof open.file === 'string' && typeof open.docKey === 'string' ? open : undefined
  }

  /**
   * The room of this open-token connection's file generation (protocol 1.10, `room/resolve`);
   * `claim: true` asks for the seed claim when it has none (an editor only, RM5).
   */
  resolveRoom(claim = false): Promise<RoomResolveResult> {
    return this.request('room/resolve', () => (claim ? { claim: true } : {}), (value) => ({ docId: typeof value.docId === 'string' ? value.docId : null, claimed: value.claimed === true, save: (value.save ?? null) as SaveState | null }))
  }

  /**
   * Starts a save of `docId`'s room (protocol 1.10, `save/begin`, D3): answers the change to write
   * and its authors, with the room in `force-save` by this session; `conflict` while another runs.
   */
  saveBegin(docId: string, trigger: SaveTrigger): Promise<SaveBeginResult> {
    return this.request('save/begin', () => ({ docId, trigger }), (value) => ({ save: value.save as SaveState, seq: value.seq as number, authors: (value.authors ?? []) as SaveAuthor[], receipt: typeof value.receipt === 'string' ? value.receipt : '' }))
  }

  /** Ends this session's save of `seq` (protocol 1.10, `save/end`): the `version` it wrote, or why it failed. */
  async saveEnd(docId: string, seq: number, outcome: { version: string } | { error: SaveFailure }): Promise<void> {
    await this.request('save/end', () => ({ docId, seq, ...('version' in outcome ? { version: outcome.version } : { version: null, error: outcome.error }) }), () => undefined)
  }

  /** Hears `docId`'s room save state change (protocol 1.10, `save/changed`). */
  onSave(docId: string, listener: (save: SaveState) => void): () => void {
    let listeners = this.saveListeners.get(docId)
    if (!listeners) this.saveListeners.set(docId, (listeners = new Set()))
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** Hears the connection's file generation get its room (protocol 1.10, `room/resolved`). */
  onRoomResolved(listener: (docId: string) => void): () => void {
    this.resolvedListeners.add(listener)
    return () => this.resolvedListeners.delete(listener)
  }

  /**
   * Everything the server listed in its most recent `sync/hello`: protocol capabilities (`leases`,
   * `headless`, a server's own names) and capability sets; empty before the first handshake. A
   * reconnect may change it (a principal's plan): read it again when the state turns `online`.
   */
  get capabilities(): readonly string[] {
    const listed = this.hello?.capabilities
    return Array.isArray(listed) ? listed.filter((capability): capability is string => typeof capability === 'string') : []
  }

  /**
   * The Kition kit platform's capability sets the server serves this principal (rule CS2), such as
   * `KitModel 1.0` and `KitCollab 1.1`: the `Name major.minor` entries of `capabilities`.
   */
  get capabilitySets(): readonly string[] {
    return capabilitySetsOf(this.capabilities)
  }

  /** Whether the server serves the capability set `set` (such as `'KitCollab 1.1'`); false before the first handshake. */
  supports(set: string): boolean {
    return servesCapabilitySet(set, this.capabilitySets)
  }

  onState(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  /**
   * Connects and performs `sync/hello`; resolves once the handshake succeeds. A `token` function
   * is called for every connection attempt (reconnects too), so a short-lived token is fresh.
   */
  async connect(url: string, token: SyncToken): Promise<HelloResult> {
    this.closed = false
    this.url = url
    this.token = token
    this.reconnectAttempt = 0
    return this.openConnection()
  }

  close(): void {
    this.closed = true
    this.clearReconnectTimer()
    this.clearFrameTimer()
    this.transport?.close()
    this.transport = undefined
    this.setState('offline')
    this.failPending(new SyncRpcError(-32000, 'closed', { code: 'unavailable' }))
    for (const item of this.pushQueue.splice(0)) item.reject(new SyncRpcError(-32000, 'closed', { code: 'unavailable' }))
  }

  /**
   * Joins `docId`'s room, or re-joins it after a reconnect. `since` is the server seq the caller
   * already has every change up to (omitted: the `seq` up to which this client itself handed on
   * every change of `docId`, or `null` with none yet, which asks for everything from the room's
   * snapshot).
   *
   * A busy room's catch-up does not fit in one `room/join` reply, so the server pages it (`more`,
   * Kition platform `docs/platform/reference/sync-protocol.md` section 3); this repeats `room/join` with `since` set to each page's
   * `seq` until `more` is `false`, combining every page's `changes` into the one result this
   * resolves with. `presence` and `role` are from the last page. A change another member makes
   * meanwhile arrives live before the pages it follows: it is held back, and is the last of `changes`.
   * A document in use hears it all the same (`onChanges`) once the server answered nothing for `LIVE_HOLD_MS`.
   *
   * A join with `since: null` (a client with no KDM state yet) may start from a shallow snapshot
   * (protocol 1.8): `start` (else the client's `start` option) asks for one. The result then says
   * `snapshot` and `shallow`, and `changes[0]` is the shallow snapshot to load as a new KDM state.
   */
  async join(docId: string, since?: number | null, start: SnapshotStart = this.options.start ?? {}): Promise<RoomJoinResult> {
    const from = since === undefined ? this.lastSeq.get(docId) ?? null : since
    const catchUp = this.holdLive(docId, from !== null)
    let caughtUp = false
    try {
      const result = await this.joinPages(docId, from, start, catchUp)
      this.joined.add(docId)
      this.roles.set(docId, result.role)
      this.receivedUpTo(docId, result.seq)
      for (const { changes, seq } of catchUp.live) {
        if (isSeq(seq) && seq <= result.seq) continue
        result.changes.push(changes)
        this.received(docId, seq)
      }
      caughtUp = true
      return { ...result, seq: this.lastSeq.get(docId) ?? result.seq }
    } finally {
      // A join the server refused, on a connection that stands: what arrived live is still news.
      this.letGo(docId, catchUp, !caughtUp && this.connectionState === 'online')
    }
  }

  /** Holds `docId`'s live changes back for a catch-up; `limited`, for `LIVE_HOLD_MS` from the first of them and from each page while somebody hears them. */
  private holdLive(docId: string, limited: boolean): CatchUp {
    const catchUp: CatchUp = {
      live: [],
      wait: () => {
        if (!limited || !catchUp.live.length) return
        if (catchUp.timer !== undefined) this.timers.clearTimeout(catchUp.timer)
        catchUp.timer = this.timers.setTimeout(() => {
          catchUp.timer = undefined
          if (this.heard(docId)) this.letGo(docId, catchUp, true)
          else catchUp.wait()
        }, LIVE_HOLD_MS)
      },
    }
    const catchUps = this.catchUps.get(docId) ?? new Set()
    this.catchUps.set(docId, catchUps.add(catchUp))
    return catchUp
  }

  /** `catchUp` holds nothing back any more; `handOn`: its live changes are handed on, unless another catch-up holds them too. With nobody to hear them they do not count as received. */
  private letGo(docId: string, catchUp: CatchUp, handOn: boolean): void {
    if (catchUp.timer !== undefined) this.timers.clearTimeout(catchUp.timer)
    const catchUps = this.catchUps.get(docId)
    if (!catchUps?.delete(catchUp)) return
    const live = catchUp.live.splice(0)
    if (!catchUps.size) this.catchUps.delete(docId)
    if (!handOn) return
    if (!catchUps.size && this.heard(docId)) for (const notice of live) this.handOn(docId, notice)
    // Another one holds them from here on, also those from before it began.
    for (const other of catchUps) {
      other.live.unshift(...live.filter((notice) => !other.live.includes(notice)))
      if (other.timer === undefined) other.wait()
    }
  }

  /** `join`'s round trips: every page after `since`, combined. */
  private async joinPages(docId: string, since: number | null, start: SnapshotStart, catchUp: CatchUp): Promise<RoomJoinResult> {
    let nextSince = since
    const changes: Uint8Array[] = []
    let snapshot = false
    let shallow = false
    let page: RoomJoinResult
    do {
      // Only a client with no KDM state may start shallow: a shallow snapshot never imports into one.
      const params = nextSince === null ? { docId, since: nextSince, ...startParams(start) } : { docId, since: nextSince }
      page = await this.request<RoomJoinResult>('room/join', () => params, (value, bins) => ({
        changes: readBins(value.changes, bins),
        seq: value.seq as number,
        more: value.more as boolean,
        presence: value.presence as Presence[],
        role: value.role as Role,
        ...(value.snapshot === true ? { snapshot: true } : {}),
        ...(value.shallow === true ? { shallow: true } : {}),
      }))
      if (page.snapshot) snapshot = true
      if (page.shallow) shallow = true
      changes.push(...page.changes)
      catchUp.wait()
      // A page that does not say where it ends has no next one to ask for.
      if (!isSeq(page.seq)) break
      nextSince = page.seq
    } while (page.more)
    return { ...page, seq: nextSince ?? page.seq, changes, ...(snapshot ? { snapshot } : {}), ...(shallow ? { shallow } : {}) }
  }

  leave(docId: string): void {
    this.joined.delete(docId)
    this.roles.delete(docId)
    this.leases.left(docId)
    this.sendNotification('room/leave', () => ({ docId }))
  }

  push(docId: string, changes: Uint8Array): Promise<ChangesPushResult> {
    return new Promise((resolve, reject) => {
      const item: QueuedPush = { docId, changes, resolve, reject }
      if (this.readyForPushes) this.sendPush(item)
      else this.pushQueue.push(item)
    })
  }

  onChanges(docId: string, listener: (notice: ChangeNotice) => void): () => void {
    return this.subscribe(this.changesListeners, docId, listener)
  }

  setPresence(docId: string, state: unknown): void {
    this.sendNotification('presence/set', () => ({ docId, state }))
  }

  onPresence(docId: string, listener: (peers: Presence[]) => void): () => void {
    return this.subscribe(this.presenceListeners, docId, listener)
  }

  /** Blobs, scoped to the document whose room uses them (protocol 1.5). */
  /**
   * Leases for coordinated objects (protocol 1.5, `lease/*`): `acquire`, `release`, `hold` (kept
   * renewed), the rooms' lease lists (`list`, `onChanged`), and `mine`. `available` is false while
   * offline or against a server that does not list the `leases` capability.
   */
  readonly leases: SyncLeases = new SyncLeases({
    request: (method, params) => this.request(method, () => params, (value) => value),
    available: () => this.connectionState === 'online' && this.capabilities.includes('leases'),
    ...this.timers,
  })

  readonly blobs = {
    has: (docId: string, hashes: string[]): Promise<BlobHasResult> => this.request('blob/has', () => ({ docId, hashes }), (value) => value as BlobHasResult),

    put: async (docId: string, data: Uint8Array, mime: string): Promise<{ hash: string }> => {
      const hash = await sha256Hex(data)
      await this.request('blob/put', (out) => ({ docId, hash, mime, data: out.bin(data) }), () => ({}))
      return { hash }
    },

    get: async (docId: string, hash: string): Promise<BlobGetResult> => {
      const result = await this.request<BlobGetResult>('blob/get', () => ({ docId, hash }), (value, bins) => ({
        data: readBin(value.data, bins),
        mime: value.mime as string,
      }))
      const actual = await sha256Hex(result.data)
      if (actual !== hash) throw new Error(`blob/get returned data hashing to ${actual}, not the requested ${hash}`)
      return result
    },
  }

  /**
   * The room's snapshot, for a client with no KDM state yet, and the `seq` it reflects; `join` with
   * that `seq` next. `start` (else the client's `start` option) may ask for a shallow one
   * (protocol 1.8), which the result then says (`shallow`).
   */
  snapshot(docId: string, start: SnapshotStart = this.options.start ?? {}): Promise<SnapshotGetResult> {
    return this.request(
      'snapshot/get',
      () => ({ docId, ...startParams(start) }),
      (value, bins) => ({ snapshot: readBin(value.snapshot, bins), seq: value.seq as number, ...(value.shallow === true ? { shallow: true } : {}) }),
    )
  }

  createRoom(docId: string, snapshot: Uint8Array, name: string, kit: string): Promise<RoomCreateResult> {
    return this.request('room/create', (out) => ({ docId, snapshot: out.bin(snapshot), name, kit }), (value) => value as RoomCreateResult)
  }

  /**
   * Makes a private room (protocol 1.9, `room/create` with `private: true`): it syncs the document
   * to this person's own devices, with no share link until they mint one (`createLink`), which
   * shares it. A server before 1.9 makes an ordinary room and answers its link.
   */
  createPrivateRoom(docId: string, snapshot: Uint8Array, name: string, kit: string): Promise<PrivateRoomCreateResult | RoomCreateResult> {
    return this.request('room/create', (out) => ({ docId, snapshot: out.bin(snapshot), name, kit, private: true }), (value) => ({ shareLink: (value.shareLink ?? null) as string | null }) as PrivateRoomCreateResult | RoomCreateResult)
  }

  /**
   * One page of the rooms this person is a member of, most recently changed first (protocol 1.9,
   * `rooms/list`); pass the answered `cursor` for the next page (`null`: none).
   */
  listRooms(options: { cursor?: string; limit?: number } = {}): Promise<RoomsListResult> {
    return this.request('rooms/list', () => ({ ...options }), (value) => ({ rooms: (value.rooms ?? []) as RoomListing[], cursor: (value.cursor ?? null) as string | null }))
  }

  /** Every room this person is a member of, all pages of `listRooms`, keyed by `docId`. */
  async listAllRooms(): Promise<RoomListing[]> {
    const rooms = new Map<string, RoomListing>()
    let cursor: string | undefined
    for (let page = 0; page < 1000; page += 1) {
      const result = await this.listRooms(cursor === undefined ? {} : { cursor })
      for (const room of result.rooms) if (!rooms.has(room.docId)) rooms.set(room.docId, room)
      if (!result.cursor) break
      cursor = result.cursor
    }
    return [...rooms.values()]
  }

  /**
   * Hears this person's document list change (protocol 1.9, `rooms/changed`): `room` is the entry
   * now, or `null` when they are no longer a member.
   */
  onRoomsChanged(listener: (docId: string, room: RoomListing | null) => void): () => void {
    this.roomsListeners.add(listener)
    return () => this.roomsListeners.delete(listener)
  }

  /** This person's account settings on the server (protocol 1.9, `account/settings`). */
  accountSettings(): Promise<AccountSettings> {
    return this.request('account/settings', () => ({}), (value) => ({ syncAll: value.syncAll === true }))
  }

  /** Changes this person's account settings (protocol 1.9, `account/update`); answers them all. */
  updateAccountSettings(patch: Partial<AccountSettings>): Promise<AccountSettings> {
    return this.request('account/update', () => ({ ...patch }), (value) => ({ syncAll: value.syncAll === true }))
  }

  /** Hears this person's account settings change on any of their devices (protocol 1.9, `account/changed`). */
  onAccountChanged(listener: (settings: AccountSettings) => void): () => void {
    this.accountListeners.add(listener)
    return () => this.accountListeners.delete(listener)
  }

  /** Resolves `shareLink` to the room it points to; `join(result.docId, ...)` actually joins it. */
  openRoom(shareLink: string): Promise<RoomOpenResult> {
    return this.request('room/open', () => ({ shareLink }), (value) => value as RoomOpenResult)
  }

  /** Mints another share link to `docId`'s room granting `role` (protocol 1.4, `room/link`; `commenter` since 1.6). */
  createLink(docId: string, role: Exclude<Role, 'owner'>): Promise<RoomLinkResult> {
    return this.request('room/link', () => ({ docId, role }), (value) => value as RoomLinkResult)
  }

  /** The room's members and working share links (protocol 1.6, `room/members`; owner or editor). */
  members(docId: string): Promise<RoomMembersResult> {
    return this.request('room/members', () => ({ docId }), (value) => value as RoomMembersResult)
  }

  /** Changes another member's role (protocol 1.6, `room/setRole`; owner only). */
  async setRole(docId: string, principalId: string, role: Exclude<Role, 'owner'>): Promise<void> {
    await this.request('room/setRole', () => ({ docId, principalId, role }), () => undefined)
  }

  /** Removes another member from the room (protocol 1.6, `room/removeMember`; owner only). */
  async removeMember(docId: string, principalId: string): Promise<void> {
    await this.request('room/removeMember', () => ({ docId, principalId }), () => undefined)
  }

  /** Revokes one of the room's share links (protocol 1.6, `room/revokeLink`; owner only). */
  async revokeLink(docId: string, shareLink: string): Promise<void> {
    await this.request('room/revokeLink', () => ({ docId, shareLink }), () => undefined)
  }

  /**
   * Hears this person's role in `docId`'s room change (protocol 1.6, `room/access`): the owner set
   * a new one, or removed them (`null`; the room is then no longer joined, and not re-joined on a
   * reconnect).
   */
  onAccess(docId: string, listener: (role: Role | null) => void): () => void {
    return this.subscribe(this.accessListeners, docId, listener)
  }

  /** The room's history checkpoints, newest first (protocol 1.5, `history/list`). */
  history(docId: string, options: { before?: number; limit?: number } = {}): Promise<HistoryListResult> {
    return this.request('history/list', () => ({ docId, ...options }), (value) => value as HistoryListResult)
  }

  /** The document as of `seq` (protocol 1.5, `history/get`). */
  historyAt(docId: string, seq: number): Promise<HistoryGetResult> {
    return this.request('history/get', () => ({ docId, seq }), (value, bins) => ({ snapshot: readBin(value.snapshot, bins), seq: value.seq as number }))
  }

  /**
   * Restores the joined room's document as of `seq` as one new change (protocol 1.5,
   * `history/restore`); the change arrives as `changes/pull` like anyone else's.
   */
  restore(docId: string, seq: number): Promise<HistoryRestoreResult> {
    return this.request('history/restore', () => ({ docId, seq }), (value) => value as HistoryRestoreResult)
  }

  /**
   * A picture of `docId`'s room as of its latest change, rendered by the kit on a server that runs
   * kits headless (protocol 1.7, `preview/get`; the server lists `headless`).
   */
  preview(docId: string, options: { page?: number; size?: number } = {}): Promise<PreviewGetResult> {
    return this.request(
      'preview/get',
      () => ({ docId, ...options }),
      (value, bins) => ({
        image: readBin(value.image, bins),
        mimeType: value.mimeType as string,
        width: value.width as number,
        height: value.height as number,
        seq: value.seq as number,
      }),
    )
  }

  /** `docId`'s room as a file in `format`, saved by the kit on the server (protocol 1.7, `export/get`). */
  exportFile(docId: string, format?: string): Promise<ExportGetResult> {
    return this.request(
      'export/get',
      () => (format === undefined ? { docId } : { docId, format }),
      (value, bins) => ({ data: readBin(value.data, bins), name: value.name as string, format: value.format as string, seq: value.seq as number }),
    )
  }

  /**
   * Runs an object-model batch on the joined room's document in the server's headless kit, as an
   * agent acting for this person (protocol 1.7, `agent/run`); the change arrives as `changes/pull`.
   */
  runAgent(docId: string, batch: unknown, prompt?: string): Promise<AgentRunResult> {
    return this.request('agent/run', () => (prompt === undefined ? { docId, batch } : { docId, batch, prompt }), (value) => value as AgentRunResult)
  }

  // -- connection lifecycle --------------------------------------------------------------------

  private async openConnection(): Promise<HelloResult> {
    this.setState('connecting')
    this.decoder = new Decoder()
    const transport = this.options.createTransport(this.url)
    this.transport = transport
    return new Promise<HelloResult>((resolve, reject) => {
      transport.onopen = () => {
        this.sendHello().then(resolve, (error: unknown) => {
          reject(error)
          // No token now, or one the server refused (it may keep the socket open): nothing more comes
          // of this attempt. It is dropped, so the next one, with backoff, asks for a token again.
          if (this.transport === transport) transport.close()
        })
      }
      transport.onerror = () => {
        /* onclose follows; nothing else to do here */
      }
      transport.onclose = () => {
        if (this.transport === transport) this.handleDisconnect()
        reject(disconnected())
      }
      transport.onmessage = (event) => {
        if (this.transport === transport) this.handleFrame(transport, event.data)
      }
    })
  }

  private async sendHello(): Promise<HelloResult> {
    const transport = this.transport
    const token = typeof this.token === 'function' ? await this.token() : this.token
    if (this.transport !== transport) throw disconnected()
    const result = await this.request<HelloResult>(
      'sync/hello',
      () => ({ protocol: SYNC_PROTOCOL, token, client: this.options.client ?? { name: '@kition/sdk/sync', version: '0.2.2027010100' }, capabilities: this.options.capabilities ?? [] }),
      (value) => value as HelloResult,
    )
    if (this.transport !== transport) throw disconnected()
    this.hello = result
    this.reconnectAttempt = 0
    this.setState('online')
    await this.rejoinAll()
    // The connection dropped while the rooms were joined again: the queue is the next one's.
    if (this.transport !== transport) throw disconnected()
    this.readyForPushes = true
    await this.flushQueue(transport)
    return result
  }

  /** Re-joins every room this client had joined, each with the `seq` it has every change up to
   * (never re-fetching history it already has), and delivers whatever catch-up changes come back.
   * A role that changed while the connection was down (a host's new open token, an owner's change
   * whose `room/access` notice could not arrive) is reported to `onAccess` listeners. */
  private async rejoinAll(): Promise<void> {
    const docIds = [...this.joined]
    await Promise.allSettled(
      docIds.map(async (docId) => {
        const before = this.roles.get(docId)
        const result = await this.join(docId, undefined, {})
        if (before !== undefined && result.role !== before) {
          for (const listener of this.accessListeners.get(docId) ?? []) listener(result.role)
        }
        for (const changes of result.changes) this.emitChanges(docId, { changes })
      }),
    )
  }

  /** Sends every queued push over `transport`, in order, waiting for each one to settle (or be
   * requeued by a disconnect) before sending the next; what is left when it drops waits for the next. */
  private async flushQueue(transport: SyncTransport | undefined): Promise<void> {
    while (this.readyForPushes && this.transport === transport) {
      const item = this.pushQueue.shift()
      if (!item) return
      await this.sendPush(item)
    }
  }

  private handleDisconnect(): void {
    if (this.closed) return
    this.clearFrameTimer()
    this.transport = undefined
    this.readyForPushes = false
    this.setState('offline')
    this.leases.disconnected()
    // In-flight pushes go back to the front of the queue, in their original order, so a
    // reconnect resends them instead of losing them; their own promise stays pending.
    const inFlightPushes: QueuedPush[] = []
    for (const [id, entry] of [...this.pending]) {
      if (entry.push) {
        inFlightPushes.push(entry.push)
        entry.onRequeue?.()
      } else {
        entry.reject(disconnected())
      }
      this.pending.delete(id)
    }
    this.pushQueue = [...inFlightPushes, ...this.pushQueue]
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.closed) return
    const delay = backoffDelay(this.reconnectAttempt, this.options.random)
    this.reconnectAttempt += 1
    const schedule = this.options.setTimeout ?? ((run: () => void, ms: number) => setTimeout(run, ms))
    this.reconnectTimer = schedule(() => {
      this.openConnection().catch(() => {
        /* handleDisconnect (via onclose) schedules the next attempt */
      })
    }, delay)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === undefined) return
    const clear = this.options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as number))
    clear(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private clearFrameTimer(): void {
    if (this.frameTimer !== undefined) this.timers.clearTimeout(this.frameTimer)
    this.frameTimer = undefined
  }

  /** Gives up a connection whose frames no longer follow one another: what waits for an answer fails (a push goes out again), and the next attempt is scheduled. */
  private drop(transport: SyncTransport): void {
    if (this.transport !== transport) return
    this.handleDisconnect()
    transport.close()
  }

  private setState(state: ConnectionState): void {
    if (this.connectionState === state) return
    this.connectionState = state
    for (const listener of this.stateListeners) listener(state)
  }

  private failPending(error: SyncRpcError): void {
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }

  // -- sending and receiving --------------------------------------------------------------------

  /** Sends one push and resolves once it settles (success, failure, or being requeued by a
   * disconnect) -- never the push's own promise, which stays pending across a requeue. */
  private sendPush(item: QueuedPush): Promise<void> {
    if (!this.transport) {
      this.pushQueue.unshift(item)
      return Promise.resolve()
    }
    const transport = this.transport
    const out = new Outgoing()
    const changes = out.bin(item.changes)
    const id = String(this.nextId++)
    const message = { jsonrpc: '2.0', id, method: 'changes/push', params: { docId: item.docId, changes } }
    return new Promise<void>((settled) => {
      this.pending.set(id, {
        push: item,
        resolve: (result) => {
          const pushResult = result as ChangesPushResult
          this.received(item.docId, pushResult.seq)
          item.resolve(pushResult)
          settled()
        },
        reject: (error) => {
          item.reject(error)
          settled()
        },
        onRequeue: settled,
      })
      for (const frame of out.finish(message)) transport.send(frame)
    })
  }

  private request<T>(method: string, buildParams: (out: Outgoing) => Record<string, unknown>, decode: (value: Record<string, unknown>, bins: Uint8Array[]) => T): Promise<T> {
    // Only `sync/hello` goes out before the connection is online. Anything else sent into a closed
    // (or not yet greeted) socket would never be answered: it fails now, as a disconnect would.
    if (!this.transport || (this.connectionState !== 'online' && method !== 'sync/hello')) return Promise.reject(disconnected())
    const out = new Outgoing()
    const params = buildParams(out)
    const id = String(this.nextId++)
    const message = { jsonrpc: '2.0', id, method, params }
    const transport = this.transport
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (result, bins) => resolve(decode(result as Record<string, unknown>, bins)),
        reject,
      })
      for (const frame of out.finish(message)) transport.send(frame)
    })
  }

  private sendNotification(method: string, buildParams: (out: Outgoing) => Record<string, unknown>): void {
    if (!this.transport || this.connectionState !== 'online') return
    const out = new Outgoing()
    const params = buildParams(out)
    const message = { jsonrpc: '2.0', method, params }
    for (const frame of out.finish(message)) this.transport.send(frame)
  }

  private handleFrame(transport: SyncTransport, data: string | ArrayBuffer): void {
    let decoded: { message: Record<string, unknown>; bins: Uint8Array[] } | undefined
    try {
      decoded = this.decoder.feed(typeof data === 'string' ? data : new Uint8Array(data))
    } catch {
      // A malformed frame is dropped; it never corrupts the decoder's state. A text frame where a binary one is due
      // says that the binary one is lost: no message after it could be read either.
      if (this.decoder.unfinished) this.drop(transport)
      return
    }
    this.clearFrameTimer()
    if (this.decoder.unfinished) this.frameTimer = this.timers.setTimeout(() => this.drop(transport), FRAME_WAIT_MS)
    if (!decoded) return
    const { message, bins } = decoded
    if (typeof message.method === 'string' && message.id === undefined) {
      this.handleNotification(message.method, message.params as Record<string, unknown>, bins)
      return
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(String(message.id))
      if (!entry) return
      this.pending.delete(String(message.id))
      if (message.error) return entry.reject(toRpcError(message.error as { code: number; message: string; data?: unknown }))
      try {
        entry.resolve(message.result, bins)
      } catch (error) {
        // An answer that lacks what its method answers (a binary frame it names): the call fails, it does not wait for ever.
        entry.reject(new SyncRpcError(-32603, `the server's answer does not read: ${error instanceof Error ? error.message : String(error)}`))
      }
    }
  }

  private handleNotification(method: string, params: Record<string, unknown>, bins: Uint8Array[]): void {
    if (method === 'changes/pull') {
      const docId = params.docId as string
      const notice = { changes: readBin(params.changes, bins), seq: params.seq as number, from: params.from as string }
      const catchUps = this.catchUps.get(docId)
      if (!catchUps) return this.handOn(docId, notice)
      for (const catchUp of catchUps) {
        catchUp.live.push(notice)
        if (catchUp.timer === undefined) catchUp.wait()
      }
      return
    }
    if (method === 'lease/changed') {
      this.leases.receive(params)
      return
    }
    if (method === 'room/access') {
      const docId = params.docId as string
      const role = (params.role ?? null) as Role | null
      if (role === null) {
        this.joined.delete(docId)
        this.roles.delete(docId)
        this.leases.left(docId)
      } else {
        this.roles.set(docId, role)
      }
      for (const listener of this.accessListeners.get(docId) ?? []) listener(role)
      return
    }
    if (method === 'rooms/changed') {
      const docId = params.docId as string
      const room = (params.room ?? null) as RoomListing | null
      for (const listener of this.roomsListeners) listener(docId, room)
      return
    }
    if (method === 'save/changed') {
      if (typeof params.docId === 'string') for (const listener of this.saveListeners.get(params.docId) ?? []) listener(params.save as SaveState)
      return
    }
    if (method === 'room/resolved') {
      if (typeof params.docId === 'string') for (const listener of this.resolvedListeners) listener(params.docId)
      return
    }
    if (method === 'account/changed') {
      const settings = { syncAll: params.syncAll === true }
      for (const listener of this.accountListeners) listener(settings)
      return
    }
    if (method === 'presence/update') {
      const docId = params.docId as string
      for (const listener of this.presenceListeners.get(docId) ?? []) listener(params.peers as Presence[])
    }
  }

  /** Whether anybody listens to `docId`'s changes. */
  private heard(docId: string): boolean {
    return Boolean(this.changesListeners.get(docId)?.size)
  }

  private emitChanges(docId: string, notice: ChangeNotice): void {
    for (const listener of this.changesListeners.get(docId) ?? []) listener(notice)
  }

  /** Hands a live change on, and counts it as received. */
  private handOn(docId: string, notice: ChangeNotice): void {
    this.emitChanges(docId, notice)
    this.received(docId, notice.seq)
  }

  /** The client has `docId`'s change `seq` (a live one, or its own the server took): `lastSeq` follows as far as nothing is missing before it. */
  private received(docId: string, seq: number | undefined): void {
    const last = this.lastSeq.get(docId)
    // Before a first join nothing says what the changes before it were.
    if (!isSeq(seq) || last === undefined || seq <= last) return
    const ahead = this.aheadSeqs.get(docId) ?? []
    this.aheadSeqs.set(docId, ahead)
    const row = ahead.find(([first, end]) => seq >= first && seq <= end + 1)
    if (row) row[1] = Math.max(row[1], seq)
    else ahead.push([seq, seq])
    this.receivedUpTo(docId, last)
  }

  /** The client has every change of `docId` up to `seq`, and those received past it (`aheadSeqs`) as far as they follow on. */
  private receivedUpTo(docId: string, seq: number): void {
    if (!isSeq(seq)) return
    const before = this.lastSeq.get(docId)
    let last = Math.max(before ?? seq, seq)
    const ahead = this.aheadSeqs.get(docId) ?? []
    for (let next; (next = ahead.find(([first, end]) => first <= last + 1 && end > last)); ) last = next[1]
    if (last === before) return
    this.lastSeq.set(docId, last)
    const left = ahead.filter(([, end]) => end > last)
    if (left.length) this.aheadSeqs.set(docId, left)
    else this.aheadSeqs.delete(docId)
  }

  private subscribe<T>(map: Map<string, Set<T>>, docId: string, listener: T): () => void {
    let set = map.get(docId)
    if (!set) map.set(docId, (set = new Set()))
    set.add(listener)
    return () => set?.delete(listener)
  }
}

/** The 1.8 params of a snapshot start, omitting what asks for nothing (a 1.7 server never sees them). */
function startParams(start: SnapshotStart): { shallow?: true; prefer?: SnapshotPreference } {
  return { ...(start.shallow ? { shallow: true as const } : {}), ...(start.prefer ? { prefer: start.prefer } : {}) }
}

function toRpcError(error: { code: number; message: string; data?: unknown }): SyncRpcError {
  return new SyncRpcError(error.code, error.message, error.data)
}
