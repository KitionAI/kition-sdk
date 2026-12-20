---
layer: guide
summary: Co-editing is in Kition One, not the SDK: the SDK's ways in are single-user, and the open sync protocol, package and crates serve hosts that build their own.
read-when: You want several people to edit one document at once, or you build co-editing yourself on the sync protocol.
deeper: ../platform/reference/sync-protocol.md, ../platform/sets/collab.md, ../platform/managed-collab.md
---

# Co-editing

Several people editing one document at the same time (co-editing, rooms, presence, share links)
is provided by **Kition One**, Kition's team workspace. The Kition SDK's ways in are single-user:
`@kition/sdk/embed`, `@kition/sdk/embed/server`, `@kition/sdk/script` and the kit editors do not
co-edit. Two tabs of one file conflict on save rather than overwrite each other.

The sync protocol stays open, for hosts that build co-editing themselves:

- [`kition-sync/1`](../platform/reference/sync-protocol.md), the protocol between an editor and a
  sync server, and [`KitCollab`](../platform/sets/collab.md), the rules a host and its server
  follow ([managed co-editing](../platform/managed-collab.md) for open tokens and saves);
- `@kition/sdk/sync`, the protocol's client and types (`SyncClient`, leases, the save state
  machine, open tokens), and the Rust crates `kition-sync-protocol` and `kition-open-token`.

A Kition document is a plain model whose changes apply in one order
([data model](../platform/data-model.md)); the SDK connects no kit KDM state to a room.
