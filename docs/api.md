# x0x Vault: APIs

## x0x routes the Vault uses

Checked against x0x 0.62.1. "Tested" means [tools/probe-x0x.mjs](../tools/probe-x0x.mjs) called it on real daemons and got the result shown in [technical-assessment.md](technical-assessment.md). "Documented" means it is in the x0x API reference but the Vault has not called it yet.

All routes need `Authorization: Bearer <token>` except `/health`. Responses are JSON with `ok: true` or `ok: false` plus `error`.

| Purpose | Route | Status |
|---|---|---|
| Health | `GET /health` | Tested |
| Identity | `GET /agent` | Tested |
| Peers, status | `GET /peers`, `GET /status` | `/peers` tested |
| Session token | `POST /auth/session` → `{session_token, expires_in, idle_timeout_secs}` | Tested |
| Refresh session | `POST /auth/session/refresh` | Tested |
| Create group | `POST /groups {name, preset: "private_secure", display_name}` → `{group_id, chat_topic, policy}` | Tested |
| List or read groups | `GET /groups`, `GET /groups/:id` | Tested (list) |
| Members | `GET /groups/:id/members` → `members[{agent_id, display_name, role, state}]` | Tested |
| Invite | `POST /groups/:id/invite {expiry_secs, intended_joiner?}` → `{invite_link, expires_at}` | Tested |
| Join | `POST /groups/join {invite, display_name}`; then `GET /groups/:id/join-status` | Join tested |
| Remove member | `DELETE /groups/:id/members/:agent_id` → `{epoch, members, removed_member}` | Tested |
| Role | `PATCH /groups/:id/members/:agent_id/role {role: "admin"\|"member"}` | Documented |
| Ban | `POST` / `DELETE /groups/:id/ban/:agent_id` | Documented |
| Group settings | `PATCH /groups/:id`, `PATCH /groups/:id/policy`, `PUT /groups/:id/display-name` | Documented |
| Leave / delete for all | `DELETE /groups/:id`, `POST /groups/:id/state/withdraw` | Documented |
| Open store | `POST /groups/:id/stores {name: "vault-v1"}` → `{id, store_id, topic, policy, epoch}` | Tested |
| Store image and limits | `GET /stores` | Tested |
| Store keys | `GET /stores/:id/keys` (id percent-encoded) | Tested |
| Store read | `GET /stores/:id/:key` → `{value, content_type, writer {verified, agent, rider}}` | Tested |
| Store write | `PUT /stores/:id/:key {value, content_type}`; 202 `published: false` means re-put to retry; 507 store full | Tested (200) |
| Store delete | `DELETE /stores/:id/:key[?absent=publish]` | Documented |
| Group encrypt / decrypt (chat) | `POST /groups/:id/secure/encrypt {payload_b64}`, `POST /groups/:id/secure/decrypt {ciphertext_b64, secret_epoch, nonce_b64?}` | Tested |
| Gossip | `POST /publish {topic, payload}`, `POST /subscribe`, `GET /events` (SSE), `GET /ws?token=<session>` | Documented |
| Send file | `POST /files/send {agent_id, filename, size, sha256, path}` → `{transfer_id}` | Tested |
| Transfers | `GET /files/transfers`, `GET /files/transfers/:id` | Tested |
| Accept / reject | `POST /files/accept/:id`, `POST /files/reject/:id {reason}` | Accept tested |
| Direct message | `POST /direct/send {agent_id, payload, logical_id, deliver_until_ms}`, `GET /direct/receipts/:logical_id?agent_id=`, `GET /direct/events` | Documented |

## Vault server API

Not built yet. It will be defined in step 2 and listed here as each route is built and tested.
