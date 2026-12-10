# x0x Vault: architecture

Status: **proposal, not built.** This describes the intended design. [project-state.md](project-state.md) says what actually exists.

## Pieces

```
 Browser (UI)  ──same origin, 127.0.0.1──►  Vault server (Node.js)  ──durable token──►  x0xd (local daemon)
                                              │                                        │
                                              ├─ key store (0600)                       ├─ group: MLS/TreeKEM
                                              ├─ encrypted piece cache                  ├─ store vault-v1
                                              ├─ transfer ledger                        ├─ file transfers
                                              └─ backup jobs ──► ant CLI ──► Autonomi    └─ direct messages, gossip

 Storage node (optional): Vault node process + its own x0xd. Not a group member. Holds ciphertext pieces only.
```

- **x0xd** does identity, groups, encryption of group traffic, the replicated store, transfers and messaging. Each user runs their own.
- **The Vault server** is the only thing that holds the durable x0x token. It encrypts and decrypts files, keeps the transfer ledger and the piece cache, relays live events to the browser, and runs backups.
- **The browser UI** is HTML5, Bootstrap 5, vanilla JavaScript and Lucide icons. It never talks to x0xd directly.

There is no central server. Everything a group shares lives in its x0x group, in its members' daemons.

## Data on each machine

| Where | What |
|---|---|
| Vault data directory (`~/Library/Application Support/x0x-vault[-name]/` on macOS) | `keys/<group_id>.json` (GVKs, 0600), `pieces/` (encrypted pieces, content-addressed by SHA-256), `ledger.json` (transfers and backups), `chat/` (message history) |
| x0x data directory | x0x's own state. The Vault reads `api.port` and `api-token` there and writes nothing. |

## The `vault-v1` store

One per group, opened with `POST /groups/:id/stores {"name":"vault-v1"}`. The store is last-writer-wins per key, so the layout makes sure two people never need to write the same key:

| Key | Written | Contents |
|---|---|---|
| `meta` | once, by the creator | Vault format version, creation time |
| `keys/<gvk name>` | once per GVK | Fingerprint, creator, time. Never the key. |
| `d/<folder id>/<rev id>` | once per folder change | Name, parent folder id, or a deletion marker |
| `f/<file id>` | once | Created by, created at, first folder |
| `v/<file id>/<version id>` | once per version | Name, folder, size, MIME type, plaintext SHA-256, owner, timestamps, encryption (`xv1`, wrapped key `w1`), pieces `[{sha256, size}]`, storage locations |
| `t/<file id>/<tombstone id>` | once per delete or restore | Deleted or restored, by, at |
| `r/<file id>/<version id>/<agent id>` | by that agent only | Which pieces it holds, verified, when |
| `loc/<file id>/<version id>/<where>` | by whoever confirmed it | Storage node or Autonomi copy, confirmed when |

Ids are 128-bit random values, hex. Names, sizes and hashes are checked before use (see [security.md](security.md)).

**Merge rules** (the same on every machine, so everyone ends up with the same view):

- A file's current version is its version record with the highest `(created_at, version id)`.
- A file is deleted when its newest tombstone record, by the same ordering, says deleted.
- A folder's current name and parent come from its newest `d/` record. A move that would create a loop is ignored, and the folder stays where it was.
- Two files with the same name in the same folder are both kept and shown with the uploader's name.

**Size:** the store must stay under 12 MiB. A version record with 64 pieces is about 3 KiB. The Vault watches `GET /stores` (`image.image_bytes`) and warns before the limit. Pruning old versions and tombstones is listed in the assessment's open questions.

## Sharing a file (first milestone)

1. Alice adds a file. Her Vault encrypts it (`xv1`), stores the pieces in her cache, and writes `f/` and `v/` records.
2. Every member's Vault sees the new version record arrive in the store.
3. Alice's Vault offers each piece to each member who has no receipt for it yet: `POST /files/send` with `path` pointing at the cached piece, `filename` = `<sha256>.xvp`. It runs a few transfers at a time and retries with back-off. Every offer is recorded in the ledger, because the daemon forgets transfers when it restarts.
4. Bob's Vault sees the offer (`file:offer` event or `GET /files/transfers`). It accepts only if the filename, size and SHA-256 match a piece in a verified version record from a member of that group. Otherwise it leaves the offer for Bob to decide.
5. When the transfer completes, the daemon has already checked SHA-256. Bob's Vault moves the piece into its cache and writes its receipt `r/...`.
6. Bob clicks download. His Vault unwraps the file key with the GVK, decrypts the pieces, checks every tag and the plaintext SHA-256, and sends the file to the browser.

Later, members can serve pieces to each other, and storage nodes can serve them too, so Alice doesn't need to stay online.

## Messaging

The Vault uses the same chat as the x0x GUI's Spaces Chat:

- Topics: `x0x.group.<first 16 hex of group id>.chat/<channel>` and `.thread/<message id>`.
- Envelope: `{v:1, enc:true, ciphertext_b64, secret_epoch, nonce_b64}`, sealed with `POST /groups/:id/secure/encrypt`.
- Channel list: the group's `channels` store.

The Vault server keeps message history on disk, not in the browser. A file reference in a message is a file id and version id. The recipient's Vault resolves it through `vault-v1`, so a message never carries a file key. Catch-up for members who were offline is an open question in the assessment.

## Storage nodes

A storage node is a Vault node process with its own x0x daemon and identity. An admin enrols it with a signed direct message. The node is never added to the group. Members send it pieces with `/files/send`, it keeps them within its quota, and it serves them back on request. Each confirmed copy is written to `loc/` by the member who confirmed it. Details belong to step 7.

## Autonomi backups

Backups reuse the Spatial Canvas approach: the `ant` CLI is called by the machine that holds the wallet, or by a delegated Archivist-style agent for members without one. Only pieces are uploaded. Cost estimate (`ant file cost`) comes before upload. Each confirmed upload is written to `loc/` with its Data Map. Details belong to step 9.
