# x0x Vault: security design

Status: **proposal, not built.** Nothing here is implemented or tested yet. This file will change as each part is built and tested, and it will say which parts are tested.

## Rules

These come from the project brief and apply to every part of the Vault:

- Never upload plaintext files to Autonomi.
- Never store plaintext file keys in shared metadata.
- Never hardcode secrets.
- Never send private keys to another user.
- Never reuse a nonce with the same key.
- Never trust file metadata without checking it.
- Never expose the durable x0x API token to websites, links or remote users.
- Bind local services to `127.0.0.1`.
- Encrypt private file contents on the originating device before they leave it.
- No central server or database.

## What protects what

| Layer | Protects | Provided by |
|---|---|---|
| Transport | Traffic between daemons | x0x (QUIC, post-quantum) |
| Group membership | Who may read the group store and chat | x0x private groups (MLS / TreeKEM) |
| Group store | Metadata travelling between members; non-members can't read it | x0x (`treekem_encrypted` store policy) |
| Direct messages | Group keys sent to one member | x0x (ML-KEM sealed, ML-DSA signed) |
| File contents | Files, wherever the bytes go: peers, storage nodes, Autonomi | **Vault file encryption (below)** |
| File keys | Each file's key | **Vault key wrapping (below)** |

The Vault's file encryption is separate from x0x's group encryption, as the brief requires. The reason is practical as well: an x0x `secure/encrypt` ciphertext can only be decrypted in the same group epoch, and the epoch changes whenever membership changes. In testing, a message encrypted before a member was removed could not be decrypted afterwards by a member who stayed. That makes it unusable for keys that must last as long as the files.

## Keys

| Key | Size | Made by | Lives in | Shared with |
|---|---|---|---|---|
| File key `FK` | 256 bit | The uploader's Vault, fresh for every file version (CSPRNG) | Only in wrapped form in the version record | Nobody in plaintext |
| Group Vault key `GVK` (versioned) | 256 bit | An admin's Vault when the group is set up, and again when someone is removed | Each member's local key store (file mode 0600, outside the x0x data directory) | Current members, one direct message each |
| x0x agent keys | | x0x | x0x | Never handled by the Vault |
| Autonomi wallet key | | The user | Environment variable on the machine that pays | Never sent anywhere (delegated pinning, as in the Spatial Canvas Archivist) |

A `GVK` is named by its version and a fingerprint: `gvk-<version>-<first 8 bytes of SHA-256(key), hex>`. Two admins who rotate at the same moment make two different keys with the same version number. The fingerprint keeps them apart, and both stay valid.

## File encryption, format `xv1`

1. Make a random 256-bit `FK` and a random 7-byte nonce prefix.
2. Split the plaintext into segments of 1 MiB (the last one may be shorter, or empty for an empty file).
3. Encrypt segment `i` with AES-256-GCM:
   - key: `FK`
   - nonce (12 bytes): nonce prefix (7) ‖ `i` as a 4-byte big-endian number ‖ `0x01` for the last segment, `0x00` otherwise
   - additional data: the header bytes (below)
4. Output: header, then each segment's ciphertext and 16-byte tag in order.

Header: `"XV1\0"`, format version (1 byte), segment size (4 bytes), nonce prefix (7 bytes), file id (16 bytes), version id (16 bytes).

Why this is safe from nonce reuse: each `FK` encrypts exactly one file version, and within it every segment has a different counter. The last-segment flag stops someone cutting the file short or adding to it without detection. Binding the header (with file and version ids) into every tag stops someone swapping segments between files.

The ciphertext is then cut into **pieces** of 16 segments (16 MiB of plaintext) for transfer, storage nodes and Autonomi. Each piece's SHA-256 and size are listed in the version record. Pieces can be checked before decryption, and a receiver never needs the whole file in memory.

## Key wrapping, scheme `w1`

The version record carries `FK` wrapped under a `GVK`:

1. Wrap key `WK = HKDF-SHA256(ikm = GVK, salt = group id bytes, info = "x0x-vault w1 wrap")`.
2. `wrapped = AES-256-GCM(WK, nonce = 12 random bytes, plaintext = FK, additional data = "x0x-vault/w1" ‖ group id ‖ file id ‖ version id ‖ GVK name)`.
3. Stored as `{ "scheme": "w1", "gvk": "<GVK name>", "nonce": "<b64>", "ct": "<b64>" }`.

Random nonces are safe here: one `WK` wraps far fewer than 2^32 keys. The additional data stops a wrapped key being copied onto another file or version.

## Sharing the group key

`GVK` travels only by x0x direct message, sealed to the one recipient:

- **Sender:** any member whose Vault holds the key. That means a new member is not stuck waiting for one particular admin.
- **Payload:** `{ "type": "vault.gvk.v1", "group_id": "...", "keys": [{ "name": "...", "key_b64": "...", "created_at": ... }] }`. This is all the versions the recipient needs, which is all of them for a new member.
- **Delivery:** a durable queued send (`deliver_until_ms`, up to 24 h) under a `logical_id` per group and key set. It is retried until the recipient comes online.
- **Receiving:** the Vault takes the keys only when:
  - the message is `verified`;
  - the sender is an active member of that group in the receiver's own roster;
  - the receiver is a member too;
  - every key's fingerprint matches a key announcement in the store.

The store holds a public **key announcement** per `GVK`, `keys/<name>`, with the fingerprint, creator and time. It never holds the key itself. A member can see a key exists that they lack, and ask for it.

**Known exposure, to be accepted or fixed:** x0x keeps queued direct-message payloads unsealed in `direct_send_outbox.json` (0600) until delivered, and the receiving daemon may record direct messages in its local history. Both are on the users' own machines, under the same protection as the x0x agent key. Before relying on this, we will test whether the Vault can turn off history recording for these messages.

## Membership changes

- **Join:** a holder sends the new member every `GVK` version. The new member can read all existing files, the same as a new member of any shared folder.
- **Removal or ban:** x0x stops the removed member reading the store at once (tested: 403). An admin's Vault makes a new `GVK` and sends it to the remaining members. New files and new versions use it.
- **What removal cannot undo:** a removed member keeps any `GVK` versions and pieces they already had. They could still decrypt files they could read before. No system can take back data someone has already downloaded. Optional re-encryption of existing files under a new key is listed as later work.

## Checking metadata

Every record read from the store is checked before it is used:

- The writer must be `verified` and an active member when the record was written. Removal and role checks use the group's signed roster.
- Ids, sizes, hashes and the scheme name must have the right shape.
- After download, every piece's SHA-256 must match the record; then every segment's GCM tag must verify.
- A file is shown as readable only when all of those pass.

## Storage nodes and Autonomi

- Storage nodes are **not** group members. They receive pieces (ciphertext) and nothing else: no `GVK`, no wrapped keys, no store access.
- Autonomi uploads are the same pieces. Uploads use `ant` private mode by default, so the Data Map stays with us. The Data Map is kept in the version record, inside the encrypted group store.
- Even so, anything uploaded to Autonomi is permanent and can't be deleted. The UI warns about this before every upload, and paid uploads need the user's approval unless they are under a spending limit the user set.

## The local server and the browser

- The Vault server binds to `127.0.0.1` only.
- It reads the durable x0x token from the data directory and keeps it in memory. The token is never sent to the browser, never put in a link, and never logged.
- The browser talks only to the Vault server, on the same origin. The server checks the `Host` and `Origin` headers on every request, to stop other websites and DNS-rebinding tricks reaching it.
- The browser holds a short-lived Vault session cookie: `HttpOnly`, `SameSite=Strict`, renewed while in use.
