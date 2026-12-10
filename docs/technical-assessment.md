# x0x Vault: initial technical assessment

Date: 10 December 2026. x0x version: 0.62.1 (tag `v0.62.1`, commit `3ff0811`). Autonomi CLI: `ant` 0.5.0.

This document records what x0x already gives us, what must be adapted, and what the Vault has to build itself. It is based on reading the x0x source and documentation at that tag, and on running [tools/probe-x0x.mjs](../tools/probe-x0x.mjs) against three real local daemons. Where the documentation and the running daemon disagree, the running daemon wins, and the difference is noted.

No Vault application code exists yet. Nothing in this document says a Vault feature works.

## Summary

x0x covers most of the hard parts: identity, encrypted private groups with invites and roles, an encrypted replicated key-value store per group, verified point-to-point file transfer, end-to-end encrypted direct messages with an offline queue, and gossip chat. The Vault can be a thin, local-first layer on top of it.

Four findings shape the design:

1. **The group's own encryption cannot hold long-lived file keys.** `POST /groups/:id/secure/encrypt` output can only be decrypted in the same epoch. After a member was removed, the remaining member got `400` decrypting a message from before the removal. So the file-key scheme must be separate from MLS, as the brief asks, and the Vault needs its own group key. We propose sharing that key over x0x direct messages (see [security.md](security.md)).
2. **File transfers are not durable.** The daemon keeps transfers only in memory, has no resume, and caps one transfer at 1 GiB. The Vault needs its own transfer ledger and splits each encrypted file into pieces.
3. **The group store is small.** 12 MiB soft limit, 16 MiB hard limit per group store, about 64 KiB per value. File contents never go in it (the brief already forbids that), and old metadata needs pruning.
4. **Private-group chat in x0x is live only.** The x0x GUI's Spaces Chat sends encrypted gossip and keeps history in the browser. A member who is offline misses messages. The Vault can reuse the same topics and envelopes, and has to add catch-up itself.

## What was tested on real daemons

The probe started three throwaway daemons (Alice, Bob, Carol) on a private test network and checked each of the following. All of them passed:

| Check | Result |
|---|---|
| `POST /auth/session` returns `session_token`, `expires_in: 600`, `idle_timeout_secs: 3600` | Yes |
| A session token can list groups, open a group store, read transfers and call `secure/encrypt` | Yes (200 each) |
| `POST /auth/session/refresh` returns a new 10-minute token | Yes |
| `POST /groups` with preset `private_secure` | Policy `invite_only`, `mls_encrypted`, `hidden`, members-only read and write. Response includes `chat_topic` `x0x.group.<first 16 hex>.chat/general` |
| `POST /groups/:id/stores {"name":"vault-v1"}` on that group | 201 for the creator, 200 when reopened. Policy `treekem_encrypted`. Every member gets the same store id |
| Signed invite with `expiry_secs: 3600`, joined by Bob and Carol | Both become `active` with role `member` |
| A member (Bob) writes to and reads from the store; reads return `writer.verified: true` and the writer's agent id | Yes |
| `secure/encrypt` by Alice, `secure/decrypt` by Bob | Plaintext matches. TreeKEM groups return no `nonce_b64` |
| `POST /files/send` with `path`, 200 KiB file, Alice to Bob | Bob sees an offer (status `Pending`), accepts, transfer completes in about 3 s, SHA-256 of the received file matches. Output lands in Bob's `<data_dir>/transfers/<id8>_<filename>` |
| `POST /files/send` with inline `data_b64` (1,000 bytes) | Accepted (not documented; the daemon body limit is 1 MiB) |
| Remove Carol | Epoch goes from 2 to 3 at once |
| After removal: Bob decrypts a new message | Yes |
| After removal: Bob decrypts a message from before the removal | **No, 400** |
| After removal: Carol decrypts a new message | No, 404 |
| After removal: Carol reads the store | No, 403 "current TreeKEM group read policy denies access" |
| `GET /stores` shows the image size and limits | `soft_limit_bytes` 12,582,912, `hard_limit_bytes` 16,777,216 |

Documentation difference: the API reference says TreeKEM-plane groups are not supported by `POST /groups/:id/stores`, and `private_secure` groups run on the TreeKEM plane. In 0.62.1 the store opens and works, with policy `treekem_encrypted`. The Spatial Canvas project has relied on this too.

## Reuse, adapt, develop

### Reuse as it is

| Need (brief step) | x0x feature | Routes |
|---|---|---|
| Daemon discovery (2) | `api.port` and `api-token` in the data directory (`~/Library/Application Support/x0x[-name]/` on macOS, `~/.local/share/x0x[-name]/` on Linux) | none |
| Status and identity (2) | Health, agent identity, peers | `GET /health` (no auth), `GET /agent`, `GET /peers`, `GET /status` |
| Short-lived auth (2) | Session tokens, 10-minute life, refresh, 60-minute idle timeout | `POST /auth/session`, `POST /auth/session/refresh` |
| Live events (2) | WebSocket and SSE streams | `GET /ws?token=<session>`, `GET /events`, `GET /direct/events` |
| Groups (3) | Named groups with presets, signed single-use expiring invites, roles, removal, bans, settings, leave, delete for everyone | `POST /groups`, `POST /groups/:id/invite`, `POST /groups/join`, `GET /groups/:id/join-status`, `GET /groups/:id/members`, `DELETE /groups/:id/members/:agent_id`, `PATCH /groups/:id/members/:agent_id/role`, `POST/DELETE /groups/:id/ban/:agent_id`, `PATCH /groups/:id`, `PATCH /groups/:id/policy`, `PUT /groups/:id/display-name`, `DELETE /groups/:id`, `POST /groups/:id/state/withdraw`, `/groups/:id/requests*` |
| Group encryption (3) | Native MLS / TreeKEM. No second group-encryption system | (built into the above) |
| Shared metadata store (3, 4) | Per-group encrypted, replicated, last-writer-wins key-value store, with verified writer per entry | `POST /groups/:id/stores`, `GET /stores`, `GET /stores/:id/keys`, `GET/PUT/DELETE /stores/:id/:key` (store id percent-encoded) |
| Point-to-point transfer (6) | Offer, accept, reject, chunked transfer (32 KiB chunks over the encrypted DM channel), SHA-256 check on receipt, progress | `POST /files/send`, `GET /files/transfers`, `GET /files/transfers/:id`, `POST /files/accept/:id`, `POST /files/reject/:id`; events `file:offer`, `file:complete` |
| Private delivery to one person, also when offline (5, 7) | Direct messages: ML-KEM sealed, ML-DSA signed, payload up to 48 KiB, durable ACK, queued sends kept up to 24 h and retried | `POST /direct/send` (with `logical_id`, `deliver_until_ms`), `GET /direct/receipts/:logical_id`, `GET /direct/events` |

### Adapt

| Need | What x0x gives | What the Vault adds |
|---|---|---|
| Never expose the durable token (2) | The token file, plus session tokens | The Vault's local server reads the token and is the only thing that uses it. The browser talks only to the Vault server (same origin, `127.0.0.1`), never to the daemon. The browser gets a short-lived Vault session, not any x0x token. |
| Files and folders metadata (4) | Last-writer-wins key-value store | A key layout where records never get overwritten by two people at once: one key per file, per version, per folder, per tombstone. The current version and folder tree are worked out from those records in a fixed order. See [architecture.md](architecture.md). |
| Transfers that survive restarts and large files (6) | In-memory transfers, 1 GiB limit, no resume | A transfer ledger on disk, encrypted pieces (16 MiB each to start with), retry with back-off, a limit on how many transfers run at once, and a receipt record per member per piece in the store. |
| Accepting offers safely (6) | Every offer waits for accept | The Vault accepts an offer only when its filename, size and SHA-256 match a piece listed in the group's metadata, written by a verified member. Anything else is left for the user or rejected. |
| Group chat (8) | Spaces Chat: encrypted gossip on `x0x.group.<sid16>.chat/<channel>` and `.thread/<msgId>`, envelope `{v:1, enc:true, ciphertext_b64, secret_epoch, nonce_b64}`, channel list in the space's `channels` store | Use the same topics and envelope so Vault chat and the x0x GUI see each other. Keep history on the Vault server, not in the browser. Catch-up for members who were offline is new work (below). |
| Autonomi backups (9) | The Spatial Canvas project already wraps `ant file upload --json`, `ant file cost`, and a delegated Archivist that pins on request | Reuse that code. Upload only Vault ciphertext pieces. Use `ant` private mode (the Data Map stays local) by default, and keep the Data Map encrypted in the Vault's own records. |
| Local server patterns (2) | The Spatial Canvas `scripts/dev-server.js` | Loopback bind, data-dir discovery including named instances, same-origin checks, and the throwaway-daemon test harness. |

### Develop

1. **Vault local server** (Node.js): token custody, proxy to the daemon for the routes the UI needs, event relay to the browser, transfer ledger, encrypted blob cache, key store.
2. **File encryption**: AES-256-GCM, one random key per file version, chunked so large files never need to fit in memory. Versioned format. See [security.md](security.md).
3. **Group Vault key and key wrapping**: a random 256-bit key per group, with versions. File keys are wrapped with it and the wrapped keys go in the metadata. The group key is shared member to member by x0x direct message and replaced when someone is removed.
4. **Metadata model and merge rules** in `vault-v1`.
5. **Transfer engine**: fan-out, retries, receipts.
6. **Storage-node process** (step 7): a separate agent that is not a group member, so it can never read the group store or decrypt anything. It holds ciphertext pieces only.
7. **Chat catch-up** for offline members (step 8).
8. **Backup jobs, spending limit and restore** (step 9).
9. **The browser UI** (step 10).
10. **Tests on real daemons and the docs set** (steps 11, 12).

## Constraints and limits to design around

| Limit | Value | Where it comes from |
|---|---|---|
| Group store image | 12 MiB soft (PUT answers 507), 16 MiB hard | `GET /stores`, API reference |
| One store value | about 64 KiB | API reference (grants section) |
| Daemon request body | 1 MiB | `src/server/mod.rs` (`DefaultBodyLimit`); inline `data_b64` only suits small files |
| One file transfer | 1 GiB (`MAX_TRANSFER_SIZE`) | `src/files/mod.rs` |
| Transfer state | memory only, lost on daemon restart, no resume | `src/files/mod.rs` |
| Direct message payload | 48 KiB (`MAX_PAYLOAD_BYTES`) | `src/dm.rs` |
| Queued direct messages | 24 h maximum, 64 sends or 4 MiB per recipient, 1,024 sends or 32 MiB per daemon | API reference, queued durable send |
| Session token | 10 min, refreshable, 60 min idle timeout | probe |
| Invites | single use, 256 live per group | API reference |
| `secure/decrypt` | only in the same epoch as the encrypt | probe and `secure_group_decrypt` source |
| Owner-only routes | `/agent/sign`, `/mls/groups*`, `/groups/secure/open-envelope`, `/groups/:id/delegate`, `/history/*` policy and search need the durable token | API reference, authentication |

## Open questions

These need a decision or a test before the step that depends on them:

1. **Group key distribution** (step 5). The proposal is x0x direct messages, sent by any current holder to a new member, with a queued send so it arrives once they come online. It needs a test that a queued send to a freshly joined, offline member arrives and that the receiver can check the sender is in the roster.
2. **Removed members and old files** (step 5). A removed member keeps whatever group-key versions and pieces they already received. The Vault can stop new access by rotating the key, but cannot take back old files. security.md says this plainly. Re-encrypting old files on removal is possible but expensive, so it would be an option, not the default.
3. **Storage-node access** (step 7). Nodes are not members, so they cannot read the store to learn which agents may fetch pieces. Proposal: an admin sends the node a signed list over direct message. Needs design.
4. **Chat catch-up** (step 8). Options: a second group store (for example `vault-chat-v1`) holding recent messages, pruned to stay under the limit; or members asking each other over direct messages. A store is simplest and stays inside x0x. Needs a size test.
5. **Store pruning** (step 4). When and how to remove old versions and tombstones before the 12 MiB limit. The store reports its image size, so the Vault can warn early.
6. **Piece size** (step 6). 16 MiB is a guess. It keeps a 10 GiB file under 700 pieces, which fits one metadata value. To be tuned with real transfers.
7. **Two daemons on two machines** (step 11). All tests so far ran on one machine. NAT traversal and transfer speed across real networks are untested.

## First milestone

The brief asks for a working two-user flow first. The smallest version:

1. The Vault server connects to the local daemon and shows identity and status.
2. Alice creates a private group; the Vault opens `vault-v1` and creates group key version 1.
3. Alice invites Bob; Bob joins; Alice's Vault sends Bob the group key by direct message.
4. Alice adds a file: the Vault encrypts it, writes the file and version records, and offers the ciphertext piece to Bob.
5. Bob's Vault checks the offer against the metadata, accepts it, verifies it, records a receipt, and Bob downloads the decrypted file.

Each step is tested on two real daemons before it is described as working.
